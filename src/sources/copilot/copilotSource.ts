// The GitHub Copilot source: one `SessionRecord` per live session (docs/design/copilot-internals.md). A session is
// live while a process that is still running holds its in-use lock. A terminal session's lock goes with it. A Chat
// view session's lock may outlive the session, so its card settles by time instead; or VS Code shuts the session
// down seconds after its turn, once the user has left the chat. A Chat view session that ended that way stays
// listed for as long as VS Code itself shows its answer as unread. Read-only and defensive: nothing here throws or
// rejects, and nothing is ever written under the Copilot home.
import { watch, type FSWatcher } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { deriveState, endsWithQuestion } from '../../model/deriveState';
import { clampStart, clampText, stripControl } from '../../model/format';
import type { SessionRecord } from '../../model/sessionRecord';
import { FormatNotes, type FormatStatus } from '../formatNotes';
import type { Disposable, SessionSource } from '../sessionSource';
import { CopilotEventsReader, type CopilotSummary } from './events';
import { CHAT_CLIENT, lockPids, parseWorkspace, SESSION_ID, TERMINAL_CLIENT, type WorkspaceInfo } from './paths';

export const SOURCE_ID = 'copilot';
export const POLL_MS = 2000;
export const WATCH_DEBOUNCE_MS = 200;
/** How often every session folder is looked at when the folder watcher reported nothing. */
export const SCAN_MS = 30_000;
/** A Chat view session with an open turn, nothing running and no new line for this long reads Idle. */
export const QUIET_MS = 30 * 60 * 1000;
/** A Chat view session with no new line for this long leaves the list. */
export const STALE_MS = 12 * 60 * 60 * 1000;
const MAX_TITLE = 120;
const MAX_FIELD = 200;
const MAX_PATH = 1024;

export interface CopilotSourceOptions {
  home: string;
  seenAt(recordId: string): number | undefined;
  dismissedAt?(recordId: string): number | undefined;
  now?(): number;
  isAlive?(pid: number): boolean;
  /**
   * The ids of the sessions VS Code itself shows as unread; none when left out. Asked at every pass, so it must be
   * cheap; `fresh` is true on the pass a live session ended, when an old answer would drop its card for a moment.
   */
  unread?(fresh: boolean): readonly string[];
  /**
   * The title VS Code shows for each session, by its id; none when left out. A Chat view session's files keep only
   * its first message as its name. Asked at every pass, so it must be cheap.
   */
  titles?(): ReadonlyMap<string, string>;
  /** 0 disables the timer and the watcher (tests call refresh()). */
  pollMs?: number;
}

interface Session {
  reader: CopilotEventsReader;
  summary?: CopilotSummary;
  workspace: WorkspaceInfo;
  workspaceStamp?: string;
}

async function list(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch {
    return [];
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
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

const tidy = (text: string | undefined, max: number): string | undefined => {
  const value = text === undefined ? '' : stripControl(text).trim();
  return value === '' ? undefined : clampText(value, max);
};

/** A title on one line, cut at its end so that it reads from its start; undefined when blank. */
const tidyTitle = (text: string | undefined): string | undefined => {
  const value = text === undefined ? '' : stripControl(text).replace(/\s+/g, ' ').trim();
  return value === '' ? undefined : clampStart(value, MAX_TITLE);
};

export class CopilotSource implements SessionSource {
  readonly id = SOURCE_ID;
  private readonly root: string;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly pollMs: number;
  private readonly sessions = new Map<string, Session>();
  /** The sessions a process held at the last pass. */
  private held = new Set<string>();
  private scanDue = true;
  private scannedAt = Number.NEGATIVE_INFINITY;
  private records: SessionRecord[] = [];
  private serialised = '[]';
  /** Shapes the files were expected to have and did not; kept for the run, since the format moves. */
  private readonly format = new FormatNotes();
  private readonly listeners = new Set<() => void>();
  private running?: Promise<void>;
  private again = false;
  private timer?: ReturnType<typeof setInterval>;
  private watcher?: FSWatcher;
  private watchTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly options: CopilotSourceOptions) {
    this.root = join(options.home, 'session-state');
    this.now = options.now?.bind(options) ?? Date.now;
    this.isAlive = options.isAlive?.bind(options) ?? processAlive;
    this.pollMs = options.pollMs ?? POLL_MS;
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    await this.refresh();
    if (this.disposed || this.pollMs <= 0) return;
    if (this.watcher === undefined) this.watch();
    this.timer ??= setInterval(() => void this.run(), this.pollMs);
  }

  /** Reads now, every session folder included. */
  refresh(): Promise<void> {
    this.scanDue = true;
    return this.run();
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
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.watchTimer);
    this.listeners.clear();
    this.sessions.clear();
  }

  private run(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    this.running = this.runPasses();
    return this.running;
  }

  private watch(): void {
    try {
      const watcher = watch(this.root, { recursive: true }, (_event, name) => this.onFolderEvent(name));
      watcher.on('error', () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
      });
      this.watcher = watcher;
    } catch {
      // The folder does not exist yet: the timer polls.
    }
  }

  /** A known session growing needs only a read; a new folder or a lock that came or went needs a scan. */
  private onFolderEvent(name: string | null): void {
    if (this.disposed) return;
    const parts = name?.split(sep) ?? [];
    const leaf = parts[parts.length - 1] ?? '';
    if (parts.length === 0 || !this.sessions.has(parts[0] ?? '') || leaf.startsWith('inuse.')) this.scanDue = true;
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      this.watchTimer = undefined;
      void this.run();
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
      const held = new Set(await this.liveSessions(now));
      if (this.disposed) return;
      const unread = this.unreadSessions(held);
      const ended = await this.recentlyWritten([...unread].filter((id) => !held.has(id)), now);
      if (this.disposed) return;
      const listed = [...held, ...ended].sort();
      const listedSet = new Set(listed);
      for (const id of [...this.sessions.keys()]) if (!listedSet.has(id)) this.sessions.delete(id);
      for (const id of listed) {
        if (this.disposed) return;
        const folder = join(this.root, id);
        let session = this.sessions.get(id);
        if (session === undefined) {
          session = { reader: new CopilotEventsReader(join(folder, 'events.jsonl')), workspace: {} };
          this.sessions.set(id, session);
        }
        session.summary = await session.reader.refresh();
        await this.readWorkspace(folder, session);
      }
      if (!this.disposed) this.publish(listed, now, held, unread);
    } catch {
      // Nothing above is expected to throw; refresh() must not reject if it does.
    }
  }

  /** The ids, sorted, of the sessions a running process holds: of every folder when a scan is due, else of the known ones. */
  private async liveSessions(now: number): Promise<string[]> {
    let ids: string[];
    if (this.scanDue || now - this.scannedAt >= SCAN_MS) {
      this.scanDue = false;
      this.scannedAt = now;
      ids = (await list(this.root)).filter((name) => SESSION_ID.test(name));
    } else {
      ids = [...this.sessions.keys()];
    }
    const live: string[] = [];
    for (const id of ids.sort()) {
      if (this.disposed) break;
      if (lockPids(await list(join(this.root, id))).some((pid) => this.isAlive(pid))) live.push(id);
    }
    return live;
  }

  /** The sessions VS Code shows as unread, by the names their folders may have. Asked afresh when a held session was let go. */
  private unreadSessions(held: ReadonlySet<string>): Set<string> {
    const fresh = [...this.held].some((id) => !held.has(id));
    this.held = new Set(held);
    try {
      return new Set((this.options.unread?.(fresh) ?? []).filter((id) => SESSION_ID.test(id)));
    } catch {
      return new Set();
    }
  }

  /**
   * Of sessions no process holds, those whose events were written within `STALE_MS`. VS Code may show a chat of any
   * age and any folder as unread; an older one is never listed, so its events are not read for it either.
   */
  private async recentlyWritten(ids: string[], now: number): Promise<string[]> {
    const recent: string[] = [];
    for (const id of ids) {
      try {
        if (now - (await stat(join(this.root, id, 'events.jsonl'))).mtimeMs <= STALE_MS) recent.push(id);
      } catch {
        // No such session in this home.
      }
    }
    return recent;
  }

  /** `workspace.yaml` is rewritten in place: it is read again when its size or time changes. */
  private async readWorkspace(folder: string, session: Session): Promise<void> {
    const path = join(folder, 'workspace.yaml');
    try {
      const info = await stat(path);
      const stamp = `${info.size}:${info.mtimeMs}`;
      if (stamp === session.workspaceStamp) return;
      session.workspace = parseWorkspace(await readFile(path, 'utf8'));
      session.workspaceStamp = stamp;
    } catch {
      // Not there yet, or being rewritten: the next pass reads it.
    }
  }

  /** The titles VS Code shows; none when its record cannot be read. */
  private hostTitles(): ReadonlyMap<string, string> {
    try {
      return this.options.titles?.() ?? new Map();
    } catch {
      return new Map();
    }
  }

  private publish(listed: string[], now: number, held: ReadonlySet<string>, unread: ReadonlySet<string>): void {
    const titles = this.hostTitles();
    const records = listed.flatMap((id) => {
      const session = this.sessions.get(id);
      const summary = session?.summary;
      if (session === undefined || summary === undefined) return [];
      this.format.sawVersion(summary.version);
      for (const kind of summary.formatNotes ?? []) this.format.add(kind);
      return this.assemble(id, summary, session.workspace, now, held.has(id), unread.has(id), titles.get(id)) ?? [];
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
   * The record for one session; undefined for one not listed (empty, of another client, left behind, or ended with
   * nothing left to read). `held`: a running process holds its lock. `unread`: VS Code shows it as unread.
   * `hostTitle`: the title VS Code shows for it.
   */
  private assemble(
    sessionId: string, s: CopilotSummary, w: WorkspaceInfo, now: number, held: boolean, unread: boolean, hostTitle: string | undefined,
  ): SessionRecord | undefined {
    if (!s.started || w.client === undefined) return undefined;
    const chat = w.client === CHAT_CLIENT;
    // An ended session is listed only for an answer of a Chat view session that VS Code still shows as unread.
    const ended = s.shutDown || !held;
    if (ended && !(chat && unread && !s.turnOpen && !s.waiting && s.lastTextAt !== undefined)) return undefined;
    if (!chat && w.client !== TERMINAL_CLIENT) {
      this.format.add('client-name');
      return undefined;
    }
    const silentFor = now - (s.lastLineAt ?? s.startedAt ?? 0);
    if (chat && silentFor > STALE_MS) return undefined;
    const settled = chat && !s.waiting && !s.toolOpen && silentFor >= QUIET_MS;
    const running = s.turnOpen && !settled;
    const id = `${SOURCE_ID}:${sessionId}`;
    const seenAt = safeMark(() => this.options.seenAt(id));
    const dismissedAt = safeMark(this.options.dismissedAt === undefined ? undefined : () => this.options.dismissedAt?.(id));
    const asksUser = endsWithQuestion(s.lastText);
    const state = deriveState({
      registryStatus: s.waiting ? 'waiting' : running ? 'busy' : 'idle',
      turnEnded: !running,
      activeSubagents: 0,
      activeBackground: 0,
      subagentsBlocking: false,
      // A turn that never closed has no answer to show as the user's turn.
      lastAssistantAt: s.turnOpen ? undefined : s.lastTextAt,
      seenAt,
      endsWithQuestion: asksUser,
      dismissedAt,
    });
    const cwd = s.cwd ?? (w.cwd === undefined ? undefined : clampStart(stripControl(w.cwd), MAX_PATH));
    const record: SessionRecord = {
      id,
      source: SOURCE_ID,
      sessionId,
      state,
      stateDetail: s.waiting ? s.waitLabel : undefined,
      endsWithQuestion: asksUser,
      // An ended session has waited since its answer, not since it was shut down.
      stateSince: running || s.waiting ? s.turnChangedAt : ended ? s.lastTextAt : Math.max(s.turnChangedAt ?? 0, s.lastTextAt ?? 0) || undefined,
      startedAt: s.startedAt,
      title: tidyTitle(hostTitle) ?? tidyTitle(w.name) ?? s.firstUserText ?? sessionId.slice(0, 8),
      cwd,
      branch: s.branch ?? tidy(w.branch, MAX_FIELD),
      model: s.model,
      effort: s.effort,
      tokens: s.tokens && { main: s.tokens },
      lastOutput: s.lastText,
      lastOutputAt: s.lastTextAt,
      activity: running ? s.activity : undefined,
      activeSubagents: 0,
      entrypoint: w.client,
    };
    for (const key of Object.keys(record) as (keyof SessionRecord)[]) {
      if (record[key] === undefined) delete record[key];
    }
    return record;
  }
}
