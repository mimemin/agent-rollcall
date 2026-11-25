// The Claude Code source: joins the registry, each session's transcript and its subagents
// into one `SessionRecord` per live interactive session (docs/design/claude-code-internals.md).
// Read-only and defensive: a session that cannot be read degrades to what the registry says,
// and nothing here throws or rejects.
//
// Cost model (spec §7 "Performance"): a refresh pass reads the registry, then the main
// transcripts in priority order, two at a time, publishing as each first read completes; the
// subagent activity scan rides along. Subagent token totals are counted in the background by
// `SubagentTotals`, one file at a time, and finished ones are kept in a `TokenCache`.
import { watch, type FSWatcher } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { deriveState, endsWithQuestion, isNotBusyBranch } from '../../model/deriveState';
import { clampStart, stripControl } from '../../model/format';
import type { BackgroundJob, SessionRecord } from '../../model/sessionRecord';
import { FormatNotes, type FormatStatus } from '../formatNotes';
import type { Disposable, SessionSource } from '../sessionSource';
import { isPidAlive, PATH_SAFE_ID, readRegistry, type RegistryEntry } from './registry';
import { SubagentTotals } from './subagentTotals';
import { SubagentTracker, type SubagentInfo } from './subagents';
import { readTaskProgress } from './taskList';
import { TokenCache } from './tokenCache';
import { AGENT_TOOL_NAMES, TranscriptReader, type TranscriptSummary } from './transcript';

export const POLL_MS = 2000;
/** Folder events arrive in bursts (one write is several events): one pass this long after the last of them. */
export const WATCH_DEBOUNCE_MS = 200;

export interface ClaudeSourceOptions {
  home: string;
  seenAt(recordId: string): number | undefined;
  /** When the user set the session's question aside without answering; undefined or omitted = never. */
  dismissedAt?(recordId: string): number | undefined;
  /** When the user stopped waiting on the session's background work; undefined or omitted = never. */
  waitsAsideAt?(recordId: string): number | undefined;
  isAlive?(pid: number): boolean;
  now?(): number;
  pollMs?: number;                // 0 disables the timer (tests call refresh())
  /** Where finished-subagent token totals are persisted (its folder must exist); omitted = memory only. */
  cacheFile?: string;
  /**
   * Sessions the official extension ran in this window in an earlier run (`ClosedSessions`): ids and
   * times only. One that has no process now is listed as closed, read from its transcript.
   */
  closed?(): { sessionId: string; startedAt?: number; lastLiveAt: number }[];
}

/** A registry entry, or the stand-in for a remembered session without a process (`closed`, pid 0, no status). */
type Entry = RegistryEntry & { closed?: true };

/** Only sessions the official extension started are remembered, so a closed one is one of them. */
const VS_CODE_ENTRYPOINT = 'claude-vscode';

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const SOURCE_ID = 'claude-code';
const MAX_FIELD = 200;
const MAX_PATH = 1024;
/** Main transcripts read at the same time within one pass. */
const CONCURRENT_READS = 2;
/** A session without a transcript has every project folder searched at most this often. */
const FULL_SCAN_MS = 30_000;
/**
 * A session absent from this many registry reads in a row loses its reader and tracker. Until then
 * its card stays, from its last registry entry, while that process is alive: a registry file caught
 * mid-write must not close the card for one pass.
 */
const MISSES_BEFORE_DROP = 3;
const AGENT_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOL_NAMES);

/** What is kept between refreshes for one session. */
interface Session {
  reader?: TranscriptReader;
  subagents?: SubagentTracker;
  /** Set once the main transcript has been read to its end. */
  summary?: TranscriptSummary;
  /** The seen mark, asked once per pass. */
  seenAt?: number;
  /** The set-aside mark, asked once per pass. */
  dismissedAt?: number;
  /** The mark of waits set aside, asked once per pass. */
  waitsAsideAt?: number;
  /** Registry reads in a row that did not list the session. */
  missed: number;
  /** The session's entry in the last registry read that listed it. */
  entry?: Entry;
  /** When every project folder was last searched for its transcript. */
  scannedAt?: number;
}

/** The mark `read` returns, or undefined when it is not a number or cannot be read. */
function safeMark(read: () => number | undefined): number | undefined {
  try {
    const at = read();
    return typeof at === 'number' ? at : undefined;
  } catch {
    return undefined;
  }
}

/** A registry string without control characters, cut to `max`; blank counts as unknown. */
function bounded(text: string | undefined, max = MAX_FIELD): string | undefined {
  if (text === undefined) return undefined;
  const clean = stripControl(text).trim();
  return clean === '' ? undefined : clampStart(clean, max);
}

/** The project folder name Claude Code derives from a working folder; only a hint for where to look first. */
const projectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9-]/g, '-');

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** One entry per session id: two processes on one session keep the one whose status changed last. */
function onePerSession(entries: RegistryEntry[]): RegistryEntry[] {
  const byId = new Map<string, RegistryEntry>();
  for (const entry of entries) {
    const kept = byId.get(entry.sessionId);
    if (kept === undefined || (entry.statusUpdatedAt ?? -Infinity) >= (kept.statusUpdatedAt ?? -Infinity)) {
      byId.set(entry.sessionId, entry);
    }
  }
  return entries.filter((entry) => byId.get(entry.sessionId) === entry);
}

/** Waiting sessions first, then busy, then the rest, closed ones last; latest status change first within each. */
function byPriority(entries: Entry[]): Entry[] {
  const rank = (e: Entry): number => (e.closed === true ? 3 : e.status === 'waiting' ? 0 : e.status === 'busy' ? 1 : 2);
  return [...entries].sort((a, b) => rank(a) - rank(b) || (b.statusUpdatedAt ?? 0) - (a.statusUpdatedAt ?? 0));
}

/** Runs `task` over `items` in order, at most `width` at a time. `task` must not reject. */
async function inLanes<T>(items: T[], width: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) await task(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
}

/**
 * The background commands to show. A closed session has none. A command still "running" from before
 * the session's process started belongs to an earlier process: nothing will ever report its end.
 */
function shownJobs(jobs: BackgroundJob[] | undefined, entry: Entry): BackgroundJob[] {
  if (jobs === undefined || entry.closed === true) return [];
  const processStart = entry.startedAt;
  return jobs.filter((job) => job.status !== 'running'
    || processStart === undefined || job.startedAt === undefined || job.startedAt >= processStart);
}

/**
 * The subagents the session's own transcript says are at work. As with commands, one known from
 * before the session's process started belongs to an earlier process: nothing will report its end.
 */
function agentsAtWork(summary: TranscriptSummary | undefined, entry: Entry): { id: string; since?: number }[] {
  if (summary?.agentsAtWork === undefined || entry.closed === true) return [];
  const processStart = entry.startedAt;
  return summary.agentsAtWork.filter(({ since }) => processStart === undefined || since === undefined || since >= processStart);
}

const WAITING_STATES: ReadonlySet<SessionRecord['state']> = new Set(['waitingOnSubagents', 'waitingOnBackground']);

/**
 * What a waiting card says about its wait. A subagent still writing ends by itself, and a busy session is
 * not only waiting: then there is nothing for the user to stop (`stoppable` false). Work without a start
 * time could not be told from what starts later.
 */
function waitFields(
  state: SessionRecord['state'], jobs: BackgroundJob[], agents: { since?: number }[], stoppable: boolean,
): Pick<SessionRecord, 'waits' | 'canStopWaiting'> {
  if (!WAITING_STATES.has(state)) return {};
  const waits: NonNullable<SessionRecord['waits']> = [
    ...jobs.map((job) => ({ label: job.label, since: job.startedAt })),
    ...agents.map(({ since }) => ({ since })),
  ].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity));
  if (waits.length === 0) return {};
  return { waits, canStopWaiting: stoppable && waits.every(({ since }) => since !== undefined) ? true : undefined };
}

/**
 * The record for one session. Without a transcript summary it holds only what the registry
 * (and the subagent scan) says: the record of a session still loading, of one without a
 * transcript, and of one whose files could not be read.
 */
function assemble(
  entry: Entry, summary?: TranscriptSummary, subagents?: SubagentInfo,
  marks: { seenAt?: number; dismissedAt?: number; waitsAsideAt?: number } = {}, loading = false,
): SessionRecord {
  // The user stopped waiting on what ran at the mark; what starts later is waited on again.
  const aside = marks.waitsAsideAt;
  const waitedOn = (since: number | undefined): boolean => aside === undefined || since === undefined || since > aside;
  // A subagent can be known both ways: its file says it runs and the transcript says it is at work.
  const atWork = agentsAtWork(summary, entry).filter(({ since }) => waitedOn(since));
  const atWorkIds = atWork.map(({ id }) => id);
  const writingInBackground = subagents?.activeBackgroundIds ?? [];
  const activeBackground = new Set([...writingInBackground, ...atWorkIds]).size;
  const activeAll = new Set([...(subagents?.activeIds ?? []), ...atWorkIds]).size;
  const closed = entry.closed === true;
  // The number on the card is the count behind the state shown: background only while not busy, none when closed.
  const activeSubagents = closed ? 0 : isNotBusyBranch(entry.status) ? activeBackground : activeAll;
  const pendingTool = summary?.pendingTool;
  const jobs = shownJobs(summary?.jobs, entry);
  const jobsWaitedOn = jobs.filter((job) => job.status === 'running' && waitedOn(job.startedAt));
  const asksUser = endsWithQuestion(summary?.lastText);
  const state = deriveState({
    closed,
    registryStatus: entry.status,
    turnEnded: summary?.turnEnded ?? false,
    activeSubagents: activeAll,
    activeBackground,
    // A foreground subagent blocks only while the main session waits on the call that started it.
    subagentsBlocking: (subagents?.blocking ?? false) && pendingTool !== undefined && AGENT_TOOLS.has(pendingTool.name),
    runningJobs: jobsWaitedOn.length,
    lastAssistantAt: summary?.lastAssistantAt,
    seenAt: marks.seenAt,
    endsWithQuestion: asksUser,
    dismissedAt: marks.dismissedAt,
  });

  let stateSince = entry.statusUpdatedAt;
  const lastAssistantAt = summary?.lastAssistantAt;
  if ((state === 'yourTurn' || state === 'unanswered' || state === 'idle') && lastAssistantAt !== undefined
    && (stateSince === undefined || lastAssistantAt > stateSince)) {
    stateSince = lastAssistantAt;
  }

  const peerName = bounded(entry.name);
  const detail = state === 'waitingForYou'
    ? [bounded(entry.waitingFor), pendingTool?.label].filter((part) => part !== undefined).join(' · ')
    : '';

  const record: SessionRecord = {
    id: `${SOURCE_ID}:${entry.sessionId}`,
    source: SOURCE_ID,
    sessionId: entry.sessionId,
    state,
    stateDetail: detail === '' ? undefined : detail,
    endsWithQuestion: asksUser,
    // A turn still open when the process went, unless the user had stopped it.
    interrupted: closed && summary !== undefined && !summary.turnEnded && summary.stoppedByUser !== true ? true : undefined,
    stateSince,
    startedAt: entry.startedAt,
    title: summary?.title ?? peerName ?? entry.sessionId.slice(0, 8),
    peerName,
    cwd: bounded(entry.cwd, MAX_PATH) ?? summary?.cwd,
    originCwd: summary?.originCwd,
    branch: summary?.branch,
    model: summary?.model,
    effort: summary?.effort,
    loading: loading || undefined,
    tokens: summary && {
      main: summary.tokens,
      subagents: subagents?.tokens,
      contextSize: summary.contextSize,
    },
    lastOutput: summary?.lastText,
    lastOutputAt: summary?.lastTextAt,
    activity: closed ? undefined : summary?.activity,
    progress: summary && readTaskProgress(summary.taskCalls),
    jobs: jobs.length > 0 ? jobs : undefined,
    activeSubagents,
    ...waitFields(state, jobsWaitedOn, atWork, isNotBusyBranch(entry.status) && writingInBackground.length === 0),
    entrypoint: bounded(entry.entrypoint),
  };
  // Unknown fields are left out, so equal records serialise equally.
  if (record.tokens?.subagents === undefined) delete record.tokens?.subagents;
  if (record.tokens?.contextSize === undefined) delete record.tokens?.contextSize;
  for (const key of Object.keys(record) as (keyof SessionRecord)[]) {
    if (record[key] === undefined) delete record[key];
  }
  return record;
}

export class ClaudeCodeSource implements SessionSource {
  readonly id = SOURCE_ID;
  private readonly home: string;
  private readonly seenAt: (recordId: string) => number | undefined;
  private readonly dismissedAt?: (recordId: string) => number | undefined;
  private readonly waitsAsideAt?: (recordId: string) => number | undefined;
  private readonly isAlive: (pid: number) => boolean;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly totals: SubagentTotals;
  private readonly closedOf?: ClaudeSourceOptions['closed'];

  /** Every session seen in a recent registry read, by session id. */
  private readonly sessions = new Map<string, Session>();
  /** The last registry read, in registry order, then the closed sessions: the records are listed in this order. */
  private entries: Entry[] = [];
  /** Session ids of the last pass, most important first: the order subagent totals are counted in. */
  private priority: string[] = [];
  private records: SessionRecord[] = [];
  private serialised = '[]';
  /** Shapes the files were expected to have and did not; kept for the run, since the format has moved. */
  private readonly format = new FormatNotes();
  private readonly listeners = new Set<() => void>();
  private running?: Promise<void>;
  private again = false;
  private timer?: ReturnType<typeof setInterval>;
  private watcher?: FSWatcher;
  /** The pass a burst of folder events is waiting for. */
  private watchTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  /** Set when a pass has read every main transcript once; background counting waits for it. */
  private firstReadsDone = false;

  constructor(options: ClaudeSourceOptions) {
    this.home = options.home;
    this.seenAt = options.seenAt.bind(options);
    this.dismissedAt = options.dismissedAt?.bind(options);
    this.waitsAsideAt = options.waitsAsideAt?.bind(options);
    this.isAlive = options.isAlive?.bind(options) ?? isPidAlive;
    this.now = options.now?.bind(options) ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.closedOf = options.closed?.bind(options);
    this.totals = new SubagentTotals({
      cache: new TokenCache(options.cacheFile),
      trackers: () => this.priority.flatMap((id) => this.sessions.get(id)?.subagents ?? []),
      now: this.now,
      onTotalChanged: () => this.publish(),
    });
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    await this.refresh();
    if (this.disposed) return;
    if (this.watcher === undefined) this.watchRegistry();
    if (this.timer === undefined && this.pollMs > 0) {
      this.timer = setInterval(() => void this.refresh(), this.pollMs);
    }
  }

  /**
   * Resolves when the records reflect the registry and every main transcript as of the call.
   * A call made while a refresh runs shares it, and one more pass follows so the request is not lost.
   */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    this.running = this.runPasses();
    return this.running;
  }

  /** Resolves when no refresh pass and no background count is queued or running. */
  async whenSettled(): Promise<void> {
    while (this.running !== undefined || this.totals.busy) {
      await this.running;
      await this.totals.settled();
    }
  }

  getRecords(): SessionRecord[] {
    return this.records;
  }

  /** The kinds of shape the files held that the readers did not know, with the newest version seen; undefined while every shape fitted. */
  formatNotes(): FormatStatus | undefined {
    return this.format.status();
  }

  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
    this.listeners.clear();
    this.totals.dispose();
    this.sessions.clear();
    this.priority = [];
  }

  /** Registry changes arrive as folder events; a missing folder or a watch error leaves the timer alone to poll. */
  private watchRegistry(): void {
    try {
      const watcher = watch(join(this.home, 'sessions'), () => this.onFolderEvent());
      watcher.on('error', () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
      });
      this.watcher = watcher;
    } catch {
      // No sessions folder yet.
    }
  }

  /** A trailing debounce: every event restarts the wait, and one pass follows the last. */
  private onFolderEvent(): void {
    if (this.disposed) return;
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      this.watchTimer = undefined;
      void this.refresh();
    }, WATCH_DEBOUNCE_MS);
  }

  private async runPasses(): Promise<void> {
    try {
      do {
        this.again = false;
        await this.pass();
      } while (this.again && !this.disposed);
    } finally {
      this.running = undefined;
    }
  }

  private async pass(): Promise<void> {
    let live: RegistryEntry[];
    try {
      live = onePerSession(await readRegistry(this.home, this.isAlive));
    } catch {
      return; // the registry could not be read at all: keep the last records
    }
    const entries: Entry[] = [...live, ...this.closedEntries(live)];
    if (this.disposed) return;
    try {
      const now = this.now();
      this.track(entries);
      await this.findTranscripts(now);
      if (this.disposed) return;
      this.publish(); // every card at once; the ones not read yet say they are loading
      this.priority = byPriority(entries).map((entry) => entry.sessionId);
      const toRead = this.priority.flatMap((id) => this.sessions.get(id) ?? []).filter((s) => s.reader !== undefined);
      await inLanes(toRead, CONCURRENT_READS, (session) => this.load(session, now));
      this.publish();
      // On a cold start the cards' own reads come first; counting subagents would be a third read.
      this.firstReadsDone = true;
      if (!this.disposed) this.totals.kick();
    } catch {
      // Nothing above is expected to throw; refresh() must not reject if it does.
    }
  }

  /**
   * Takes a registry read: new sessions are added, absent ones are dropped after a few reads in a row.
   * Until then an absent session keeps its card from its last entry, unless its process has exited or
   * now lists another session.
   */
  private track(entries: Entry[]): void {
    const live = new Set(entries.map((entry) => entry.sessionId));
    const livePids = new Set(entries.map((entry) => entry.pid));
    const kept: Entry[] = [];
    for (const [sessionId, session] of this.sessions) {
      if (live.has(sessionId)) continue;
      // A half-written registry file must not cost a full re-read of the transcript, nor the card.
      if (++session.missed >= MISSES_BEFORE_DROP) {
        this.sessions.delete(sessionId);
        continue;
      }
      const last = session.entry;
      // A closed session no longer remembered (dismissed, or grown too old) has no process to wait for.
      if (last !== undefined && last.closed !== true && !livePids.has(last.pid) && this.safeIsAlive(last.pid)) {
        kept.push(last);
        this.readMarks(session, sessionId);
      }
    }
    for (const entry of entries) {
      let session = this.sessions.get(entry.sessionId);
      if (session === undefined) {
        session = { missed: 0 };
        this.sessions.set(entry.sessionId, session);
      }
      session.missed = 0;
      session.entry = entry;
      this.readMarks(session, entry.sessionId);
    }
    // Registry order is pid order; a kept entry takes its old place.
    this.entries = kept.length === 0 ? entries : [...entries, ...kept].sort((a, b) => a.pid - b.pid);
  }

  /**
   * The remembered sessions that have no process, as entries without a pid or a status; the time
   * they were last live stands in for the time of their last status change. A list that throws, or
   * an id that could not be a transcript file name, is ignored.
   */
  private closedEntries(live: RegistryEntry[]): Entry[] {
    let remembered: unknown;
    try {
      remembered = this.closedOf?.();
    } catch {
      return [];
    }
    if (!Array.isArray(remembered)) return [];
    const taken = new Set(live.map((entry) => entry.sessionId));
    const entries: Entry[] = [];
    for (const item of remembered as unknown[]) {
      if (typeof item !== 'object' || item === null) continue;
      const { sessionId, startedAt, lastLiveAt } = item as Record<string, unknown>;
      if (typeof sessionId !== 'string' || !PATH_SAFE_ID.test(sessionId) || taken.has(sessionId)) continue;
      taken.add(sessionId);
      const entry: Entry = { pid: 0, sessionId, closed: true, entrypoint: VS_CODE_ENTRYPOINT };
      if (isFiniteNumber(startedAt)) entry.startedAt = startedAt;
      if (isFiniteNumber(lastLiveAt)) entry.statusUpdatedAt = lastLiveAt;
      entries.push(entry);
    }
    return entries;
  }

  /** The ids the host remembers as closed right now; none when it cannot be asked. */
  private rememberedIds(): Set<string> {
    const ids = new Set<string>();
    try {
      const remembered: unknown = this.closedOf?.();
      if (!Array.isArray(remembered)) return ids;
      for (const item of remembered as unknown[]) {
        const sessionId = typeof item === 'object' && item !== null ? (item as Record<string, unknown>).sessionId : undefined;
        if (typeof sessionId === 'string') ids.add(sessionId);
      }
    } catch {
      ids.clear();
    }
    return ids;
  }

  /** A pid check that throws counts as an exited process: a kept card is never guessed alive. */
  private safeIsAlive(pid: number): boolean {
    try {
      return this.isAlive(pid);
    } catch {
      return false;
    }
  }

  /** Asks for the session's seen and set-aside marks; one that cannot be read counts as "never", and the rest of the record stays. */
  private readMarks(session: Session, sessionId: string): void {
    const recordId = `${SOURCE_ID}:${sessionId}`;
    session.seenAt = safeMark(() => this.seenAt(recordId));
    session.dismissedAt = safeMark(() => this.dismissedAt?.(recordId));
    session.waitsAsideAt = safeMark(() => this.waitsAsideAt?.(recordId));
  }

  /**
   * Reads one session's main transcript and scans its subagents; publishes when the first read
   * that reaches the end is done. A read that stops short keeps the last full summary, or the
   * loading marker when there is none yet: a partial read is never shown as the session.
   */
  private async load(session: Session, now: number): Promise<void> {
    const { reader, subagents } = session;
    if (this.disposed || reader === undefined || subagents === undefined) return;
    const first = session.summary === undefined;
    try {
      const [summary] = await Promise.all([reader.refresh(), subagents.refresh(now)]);
      if (reader.atEnd) session.summary = summary;
    } catch {
      // Degrade to the registry record; the next pass looks for the transcript again.
      session.reader = undefined;
      session.subagents = undefined;
      session.summary = undefined;
    }
    if (this.disposed) return;
    if (first && session.summary !== undefined) this.publish();
    if (this.firstReadsDone) this.totals.kick();
  }

  /** Builds the records from what is known now and tells the listeners when they changed. */
  private publish(): void {
    if (this.disposed) return;
    // A closed session is all transcript: without one there is nothing to show and nothing to open.
    // It is also asked for again here: one dismissed while this pass ran must not come back with it.
    const closedNow = this.entries.some((entry) => entry.closed === true) ? this.rememberedIds() : undefined;
    const listed = this.entries.filter((entry) => entry.closed !== true
      || (closedNow?.has(entry.sessionId) === true && this.sessions.get(entry.sessionId)?.reader !== undefined));
    for (const entry of listed) {
      this.format.sawVersion(entry.version);
      if (entry.statusUnknown === true) this.format.add('registry-status');
      const summary = this.sessions.get(entry.sessionId)?.summary;
      this.format.sawVersion(summary?.version);
      for (const kind of summary?.formatNotes ?? []) this.format.add(kind);
    }
    const records = listed.map((entry) => {
      const s = this.sessions.get(entry.sessionId);
      try {
        const loading = s?.reader !== undefined && s.summary === undefined;
        return assemble(entry, s?.summary, s?.subagents?.info(), { seenAt: s?.seenAt, dismissedAt: s?.dismissedAt, waitsAsideAt: s?.waitsAsideAt }, loading);
      } catch {
        return assemble(entry);
      }
    });
    // A new note fires the listeners too, with the records unchanged.
    const serialised = JSON.stringify(records) + this.format.key();
    if (serialised === this.serialised) return;
    this.records = records;
    this.serialised = serialised;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // A failing listener must not stop the others.
      }
    }
  }

  /**
   * Looks for `projects/<folder>/<sessionId>.jsonl` of sessions without a transcript yet: in the
   * folder named after the working folder on every pass, in every folder at most every
   * `FULL_SCAN_MS`. Found paths are kept, so this costs nothing once every live session has one.
   */
  private async findTranscripts(now: number): Promise<void> {
    const wanted = this.entries.filter((entry) =>
      PATH_SAFE_ID.test(entry.sessionId) && this.sessions.get(entry.sessionId)?.reader === undefined);
    if (wanted.length === 0) return;
    const projects = join(this.home, 'projects');
    const hintOf = (entry: Entry): string | undefined => (entry.cwd === undefined ? undefined : projectSlug(entry.cwd));

    const notInHint: Entry[] = [];
    await Promise.all(wanted.map(async (entry) => {
      const hint = hintOf(entry);
      if (hint !== undefined && await isFile(join(projects, hint, `${entry.sessionId}.jsonl`))) {
        this.attach(entry.sessionId, projects, hint);
      } else {
        notInHint.push(entry);
      }
    }));

    const due = notInHint.filter((entry) => {
      const session = this.sessions.get(entry.sessionId);
      // A closed session's transcript is not being written: one search of every folder settles it.
      if (session === undefined || (session.scannedAt !== undefined && (entry.closed === true || now - session.scannedAt < FULL_SCAN_MS))) return false;
      session.scannedAt = now;
      return true;
    });
    if (due.length === 0) return;
    let folders: string[];
    try {
      folders = (await readdir(projects, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }
    await Promise.all(due.map(async (entry) => {
      const hint = hintOf(entry);
      for (const folder of folders) {
        if (folder === hint) continue;
        if (await isFile(join(projects, folder, `${entry.sessionId}.jsonl`))) {
          this.attach(entry.sessionId, projects, folder);
          return;
        }
      }
    }));
  }

  private attach(sessionId: string, projects: string, folder: string): void {
    const session = this.sessions.get(sessionId);
    if (this.disposed || session === undefined) return;
    session.reader = new TranscriptReader(join(projects, folder, `${sessionId}.jsonl`));
    session.subagents = new SubagentTracker(join(projects, folder, sessionId, 'subagents'));
  }
}
