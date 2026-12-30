// The Codex source: one `SessionRecord` per live interactive Codex thread (docs/design/codex-internals.md).
// A thread is live while Codex keeps its lock file in `thread-writer-locks`; its card is read from its session
// file and titled from `session_index.jsonl`. Read-only and defensive: nothing here throws or rejects, and
// nothing is ever written under the Codex home.
import { watch, type FSWatcher } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deriveState, endsWithQuestion } from '../../model/deriveState';
import { clampText, stripControl } from '../../model/format';
import type { SessionRecord } from '../../model/sessionRecord';
import { FormatNotes, type FormatStatus } from '../formatNotes';
import { JsonlReader, type LineAccumulator } from '../jsonlReader';
import type { Disposable, SessionSource } from '../sessionSource';
import { dayFolder, threadTime, THREAD_ID } from './paths';
import { RolloutReader, type RolloutSummary } from './rollout';

export const SOURCE_ID = 'codex';
export const POLL_MS = 2000;
export const WATCH_DEBOUNCE_MS = 200;
/** How Codex names the sessions a person talks to; any other originator (a headless run, say) is not listed. */
export const INTERACTIVE_ORIGINATORS: readonly string[] = ['codex-tui', 'codex_vscode'];
/** A lock whose session shows no activity for this long is taken for one a crash left behind. */
export const STALE_MS = 12 * 60 * 60 * 1000;
/** A live thread whose session file was not found has the recent day folders searched at most this often. */
const SEARCH_MS = 30_000;
/** How many of the most recent day folders that search looks in. */
const SEARCH_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far up an agent's line of parents is followed to the thread the user started. */
const MAX_AGENT_DEPTH = 16;
const MAX_TITLE = 120;

export interface CodexSourceOptions {
  home: string;
  seenAt(recordId: string): number | undefined;
  dismissedAt?(recordId: string): number | undefined;
  now?(): number;
  /**
   * The threads this window had live when it last ran and that have not been live since (ids and times only). One
   * with no lock now whose turn never ended is listed as a closed card that says it was interrupted.
   */
  closed?(): readonly { sessionId: string; startedAt?: number; lastLiveAt: number }[];
  /** 0 disables the timer and the watcher (tests call refresh()). */
  pollMs?: number;
}

interface Thread {
  path?: string;
  reader?: RolloutReader;
  summary?: RolloutSummary;
  searchedAt?: number;
}

/** Thread names from `session_index.jsonl`; a later line for a thread replaces an earlier one. */
class TitleAccumulator implements LineAccumulator<Map<string, string>> {
  private readonly titles = new Map<string, string>();

  add(entry: unknown): void {
    if (typeof entry !== 'object' || entry === null) return;
    const { id, thread_name: name } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || typeof name !== 'string') return;
    const title = stripControl(name).trim();
    if (title !== '') this.titles.set(id, clampText(title, MAX_TITLE));
  }

  summary(): Map<string, string> {
    return this.titles;
  }
}

async function list(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch {
    return [];
  }
}

function safeMark(read: (() => number | undefined) | undefined): number | undefined {
  try {
    const at = read?.();
    return typeof at === 'number' ? at : undefined;
  } catch {
    return undefined;
  }
}

export class CodexSource implements SessionSource {
  readonly id = SOURCE_ID;
  private readonly home: string;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly threads = new Map<string, Thread>();
  private readonly titles: JsonlReader<Map<string, string>>;
  private titleMap = new Map<string, string>();
  private order: string[] = [];
  /** The remembered threads without a lock, with when each was last live: listed after the live ones. */
  private closedAt = new Map<string, number>();
  private records: SessionRecord[] = [];
  private serialised = '[]';
  /** Shapes the files were expected to have and did not; kept for the run, since the format has moved. */
  private readonly format = new FormatNotes();
  private readonly listeners = new Set<() => void>();
  private running?: Promise<void>;
  private again = false;
  private timer?: ReturnType<typeof setInterval>;
  private watchers: FSWatcher[] = [];
  private watchTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly options: CodexSourceOptions) {
    this.home = options.home;
    this.now = options.now?.bind(options) ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.titles = new JsonlReader(join(this.home, 'session_index.jsonl'), () => new TitleAccumulator());
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    await this.refresh();
    if (this.disposed || this.pollMs <= 0) return;
    if (this.watchers.length === 0) this.watch();
    this.timer ??= setInterval(() => void this.refresh(), this.pollMs);
  }

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    this.running = this.runPasses();
    return this.running;
  }

  /** The kinds of shape the files held that the reader did not know, with the newest version seen; undefined while every shape fitted. */
  formatNotes(): FormatStatus | undefined {
    return this.format.status();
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
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    clearTimeout(this.watchTimer);
    this.listeners.clear();
    this.threads.clear();
  }

  /** Locks come and go in one folder, session files grow in another: either starts a pass soon. */
  private watch(): void {
    for (const [folder, recursive] of [[join(this.home, 'thread-writer-locks'), false], [join(this.home, 'sessions'), true]] as const) {
      try {
        const watcher = watch(folder, { recursive }, () => this.onFolderEvent());
        watcher.on('error', () => {
          watcher.close();
          this.watchers = this.watchers.filter((w) => w !== watcher);
        });
        this.watchers.push(watcher);
      } catch {
        // The folder does not exist yet: the timer polls.
      }
    }
  }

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
    try {
      const now = this.now();
      const live = (await list(join(this.home, 'thread-writer-locks')))
        .filter((name) => name.endsWith('.lock') && !name.startsWith('.'))
        .map((name) => name.slice(0, -'.lock'.length))
        .filter((id) => THREAD_ID.test(id));
      if (this.disposed) return;
      const liveSet = new Set(live);
      this.closedAt = this.rememberedClosed(liveSet);
      for (const id of [...this.threads.keys()]) if (!liveSet.has(id) && !this.closedAt.has(id)) this.threads.delete(id);
      for (const id of [...live, ...this.closedAt.keys()]) if (!this.threads.has(id)) this.threads.set(id, {});
      this.order = live;
      await this.locate(now);
      for (const [, thread] of this.threads) {
        if (this.disposed) return;
        if (thread.reader !== undefined) thread.summary = await thread.reader.refresh();
      }
      this.titleMap = await this.titles.refresh();
      if (!this.disposed) this.publish(now);
    } catch {
      // Nothing above is expected to throw; refresh() must not reject if it does.
    }
  }

  /** The remembered threads that hold no lock now, with when each was last live; none when the list cannot be read. */
  private rememberedClosed(live: ReadonlySet<string>): Map<string, number> {
    const closed = new Map<string, number>();
    try {
      for (const item of this.options.closed?.() ?? []) {
        const { sessionId, lastLiveAt } = item;
        if (typeof sessionId !== 'string' || !THREAD_ID.test(sessionId) || live.has(sessionId) || closed.has(sessionId)) continue;
        if (typeof lastLiveAt === 'number' && Number.isFinite(lastLiveAt)) closed.set(sessionId, lastLiveAt);
      }
    } catch {
      // A list that cannot be read brings no card back.
    }
    return closed;
  }

  /**
   * Finds the session file of each live thread that has none yet: first in the day folders around the time
   * its id gives, then, at most every `SEARCH_MS`, in the most recent day folders. A thread with no message
   * yet has a lock but no file; it is looked for again on later passes.
   */
  private async locate(now: number): Promise<void> {
    const missing = [...this.threads].filter(([, t]) => t.path === undefined);
    if (missing.length === 0) return;
    const nearby = new Set<string>();
    for (const [id] of missing) {
      const at = threadTime(id);
      if (at !== undefined) for (const day of [at - DAY_MS, at, at + DAY_MS]) nearby.add(dayFolder(this.home, day));
    }
    const due = missing.some(([, t]) => t.searchedAt === undefined || now - t.searchedAt >= SEARCH_MS);
    const folders = [...nearby, ...(due ? await this.recentDays() : [])];
    if (due) for (const [, t] of missing) t.searchedAt = now;
    const wanted = new Map(missing.map(([id, t]) => [`-${id}.jsonl`, t]));
    for (const folder of new Set(folders)) {
      for (const name of await list(folder)) {
        if (!name.startsWith('rollout-')) continue;
        for (const [suffix, thread] of wanted) {
          if (!name.endsWith(suffix)) continue;
          thread.path = join(folder, name);
          thread.reader = new RolloutReader(thread.path);
          wanted.delete(suffix);
        }
      }
      if (wanted.size === 0) return;
    }
  }

  /** The most recent `SEARCH_DAYS` day folders under `sessions`, newest first. */
  private async recentDays(): Promise<string[]> {
    const root = join(this.home, 'sessions');
    const days: string[] = [];
    const desc = (names: string[]): string[] => names.filter((n) => /^\d+$/.test(n)).sort().reverse();
    for (const year of desc(await list(root))) {
      for (const month of desc(await list(join(root, year)))) {
        for (const day of desc(await list(join(root, year, month)))) {
          days.push(join(root, year, month, day));
          if (days.length >= SEARCH_DAYS) return days;
        }
      }
    }
    return days;
  }

  private publish(now: number): void {
    const ids = [...this.order, ...this.closedAt.keys()];
    const agents = this.workingAgents();
    const records = ids.flatMap((id) => {
      const summary = this.threads.get(id)?.summary;
      this.format.sawVersion(summary?.version);
      for (const kind of summary?.formatNotes ?? []) this.format.add(kind);
      return summary === undefined ? [] : this.assemble(id, summary, now, agents.get(id) ?? 0, this.closedAt.get(id)) ?? [];
    });
    // A new note fires the listeners too, with the records unchanged.
    const serialised = JSON.stringify(records) + this.format.key();
    if (serialised === this.serialised) return;
    this.serialised = serialised;
    this.records = records;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One listener's fault never stops the others.
      }
    }
  }

  /**
   * How many live agents work under each thread the user started, by that thread's id. An agent of an agent counts
   * on the thread at the top; a thread of Codex's own that is not an agent (the review of a command) counts nowhere.
   */
  private workingAgents(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const id of this.order) {
      const summary = this.threads.get(id)?.summary;
      if (summary?.child !== 'agent' || !summary.turnRunning) continue;
      let top: string | undefined = summary.parentThreadId;
      for (let hops = 0; top !== undefined && hops < MAX_AGENT_DEPTH; hops++) {
        const parent = this.threads.get(top)?.summary?.parentThreadId;
        if (parent === undefined) break;
        top = parent;
      }
      if (top !== undefined) counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * The record for one thread; undefined for a session not listed (headless, unknown, one Codex started itself, a
   * lock left behind, or a closed one whose turn had ended). `agents`: the agents working under it. `closedAt`: a
   * remembered thread with no lock now, last live then.
   */
  private assemble(threadId: string, s: RolloutSummary, now: number, agents: number, closedAt?: number): SessionRecord | undefined {
    if (s.originator === undefined || !INTERACTIVE_ORIGINATORS.includes(s.originator)) return undefined;
    // An agent, or the review of a command: part of the thread that started it, with that thread's originator.
    if (s.child !== undefined) return undefined;
    const closed = closedAt !== undefined;
    // Only a turn the window or the computer cut off brings a closed thread back; a stopped turn has ended.
    if (closed && !s.turnRunning) return undefined;
    const lastActivity = Math.max(s.startedAt ?? 0, s.turnChangedAt ?? 0, s.lastTextAt ?? 0);
    // The remembered list has its own age limit; this one is for a lock a crash left behind.
    if (!closed && now - lastActivity > STALE_MS) return undefined;
    const id = `${SOURCE_ID}:${threadId}`;
    const seenAt = safeMark(() => this.options.seenAt(id));
    const dismissedAt = safeMark(this.options.dismissedAt === undefined ? undefined : () => this.options.dismissedAt?.(id));
    const asksUser = endsWithQuestion(s.lastText);
    const waiting = s.turnRunning && s.pending?.escalated === true;
    // Counted only inside a running turn: whether an agent left working wakes a thread whose turn ended is not known.
    const activeSubagents = s.turnRunning && !closed ? agents : 0;
    const state = deriveState({
      closed,
      registryStatus: !s.turnRunning ? 'idle' : waiting ? 'waiting' : 'busy',
      turnEnded: !s.turnRunning,
      activeSubagents,
      activeBackground: 0,
      subagentsBlocking: false,
      lastAssistantAt: s.turnRunning ? undefined : s.lastTextAt,
      seenAt,
      endsWithQuestion: asksUser,
      dismissedAt,
    });
    const record: SessionRecord = {
      id,
      source: SOURCE_ID,
      sessionId: threadId,
      state,
      stateDetail: waiting && !closed ? s.pending?.label : undefined,
      endsWithQuestion: asksUser,
      interrupted: closed ? true : undefined,
      // A closed card has been closed since its thread was last seen live.
      stateSince: closed ? closedAt : s.turnRunning ? s.turnChangedAt : Math.max(s.turnChangedAt ?? 0, s.lastTextAt ?? 0) || undefined,
      startedAt: s.startedAt,
      title: this.titleMap.get(threadId) ?? s.firstUserText ?? threadId.slice(0, 8),
      cwd: s.cwd,
      latestCwd: s.latestCwd,
      branch: s.branch,
      model: s.model,
      effort: s.effort,
      tokens: s.tokens && { main: s.tokens, contextSize: s.contextSize },
      lastOutput: s.lastText,
      lastOutputAt: s.lastTextAt,
      activity: s.turnRunning && !closed ? s.pending?.label : undefined,
      progress: s.progress,
      activeSubagents,
      entrypoint: s.originator,
    };
    if (record.tokens?.contextSize === undefined) delete record.tokens?.contextSize;
    for (const key of Object.keys(record) as (keyof SessionRecord)[]) {
      if (record[key] === undefined) delete record[key];
    }
    return record;
  }
}
