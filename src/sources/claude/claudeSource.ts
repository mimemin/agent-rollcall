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
import type { SessionRecord } from '../../model/sessionRecord';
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
  isAlive?(pid: number): boolean;
  now?(): number;
  pollMs?: number;                // 0 disables the timer (tests call refresh())
  /** Where finished-subagent token totals are persisted (its folder must exist); omitted = memory only. */
  cacheFile?: string;
}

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
  /** Registry reads in a row that did not list the session. */
  missed: number;
  /** The session's entry in the last registry read that listed it. */
  entry?: RegistryEntry;
  /** When every project folder was last searched for its transcript. */
  scannedAt?: number;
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

/** Waiting sessions first, then busy, then the rest; latest status change first within each. */
function byPriority(entries: RegistryEntry[]): RegistryEntry[] {
  const rank = (e: RegistryEntry): number => (e.status === 'waiting' ? 0 : e.status === 'busy' ? 1 : 2);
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
 * The record for one session. Without a transcript summary it holds only what the registry
 * (and the subagent scan) says: the record of a session still loading, of one without a
 * transcript, and of one whose files could not be read.
 */
function assemble(entry: RegistryEntry, summary?: TranscriptSummary, subagents?: SubagentInfo, seenAt?: number, loading = false): SessionRecord {
  const activeBackground = subagents?.activeBackground ?? 0;
  // The number on the card is the count behind the state shown: background only while not busy.
  const activeSubagents = isNotBusyBranch(entry.status) ? activeBackground : subagents?.active ?? 0;
  const pendingTool = summary?.pendingTool;
  const state = deriveState({
    registryStatus: entry.status,
    turnEnded: summary?.turnEnded ?? false,
    activeSubagents: subagents?.active ?? 0,
    activeBackground,
    // A foreground subagent blocks only while the main session waits on the call that started it.
    subagentsBlocking: (subagents?.blocking ?? false) && pendingTool !== undefined && AGENT_TOOLS.has(pendingTool.name),
    lastAssistantAt: summary?.lastAssistantAt,
    seenAt,
  });

  let stateSince = entry.statusUpdatedAt;
  const lastAssistantAt = summary?.lastAssistantAt;
  if ((state === 'yourTurn' || state === 'idle') && lastAssistantAt !== undefined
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
    endsWithQuestion: endsWithQuestion(summary?.lastText),
    stateSince,
    startedAt: entry.startedAt,
    title: summary?.title ?? peerName ?? entry.sessionId.slice(0, 8),
    peerName,
    cwd: bounded(entry.cwd, MAX_PATH) ?? summary?.cwd,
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
    activity: summary?.activity,
    progress: summary && readTaskProgress(summary.taskCalls),
    activeSubagents,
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
  private readonly isAlive: (pid: number) => boolean;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly totals: SubagentTotals;

  /** Every session seen in a recent registry read, by session id. */
  private readonly sessions = new Map<string, Session>();
  /** The last registry read, in registry order: the records are listed in this order. */
  private entries: RegistryEntry[] = [];
  /** Session ids of the last pass, most important first: the order subagent totals are counted in. */
  private priority: string[] = [];
  private records: SessionRecord[] = [];
  private serialised = '[]';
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
    this.isAlive = options.isAlive?.bind(options) ?? isPidAlive;
    this.now = options.now?.bind(options) ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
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
    let entries: RegistryEntry[];
    try {
      entries = onePerSession(await readRegistry(this.home, this.isAlive));
    } catch {
      return; // the registry could not be read at all: keep the last records
    }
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
  private track(entries: RegistryEntry[]): void {
    const live = new Set(entries.map((entry) => entry.sessionId));
    const livePids = new Set(entries.map((entry) => entry.pid));
    const kept: RegistryEntry[] = [];
    for (const [sessionId, session] of this.sessions) {
      if (live.has(sessionId)) continue;
      // A half-written registry file must not cost a full re-read of the transcript, nor the card.
      if (++session.missed >= MISSES_BEFORE_DROP) {
        this.sessions.delete(sessionId);
        continue;
      }
      const last = session.entry;
      if (last !== undefined && !livePids.has(last.pid) && this.safeIsAlive(last.pid)) {
        kept.push(last);
        session.seenAt = this.safeSeenAt(`${SOURCE_ID}:${sessionId}`);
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
      session.seenAt = this.safeSeenAt(`${SOURCE_ID}:${entry.sessionId}`);
    }
    // Registry order is pid order; a kept entry takes its old place.
    this.entries = kept.length === 0 ? entries : [...entries, ...kept].sort((a, b) => a.pid - b.pid);
  }

  /** A pid check that throws counts as an exited process: a kept card is never guessed alive. */
  private safeIsAlive(pid: number): boolean {
    try {
      return this.isAlive(pid);
    } catch {
      return false;
    }
  }

  /** A seen mark that cannot be read counts as "never seen"; the rest of the record stays. */
  private safeSeenAt(recordId: string): number | undefined {
    try {
      const seenAt = this.seenAt(recordId);
      return typeof seenAt === 'number' ? seenAt : undefined;
    } catch {
      return undefined;
    }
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
    const records = this.entries.map((entry) => {
      const s = this.sessions.get(entry.sessionId);
      try {
        const loading = s?.reader !== undefined && s.summary === undefined;
        return assemble(entry, s?.summary, s?.subagents?.info(), s?.seenAt, loading);
      } catch {
        return assemble(entry);
      }
    });
    const serialised = JSON.stringify(records);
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
    const hintOf = (entry: RegistryEntry): string | undefined => (entry.cwd === undefined ? undefined : projectSlug(entry.cwd));

    const notInHint: RegistryEntry[] = [];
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
      if (session === undefined || (session.scannedAt !== undefined && now - session.scannedAt < FULL_SCAN_MS)) return false;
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
