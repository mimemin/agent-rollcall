// The Claude Code source: joins the registry, each session's transcript and its subagents
// into one `SessionRecord` per live interactive session (docs/design/claude-code-internals.md).
// Read-only and defensive: a session that cannot be read degrades to what the registry says,
// and nothing here throws or rejects.
import { watch, type FSWatcher } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { deriveState, endsWithQuestion } from '../../model/deriveState';
import { clampStart, stripControl } from '../../model/format';
import { zeroTokens, type SessionRecord } from '../../model/sessionRecord';
import type { Disposable, SessionSource } from '../sessionSource';
import { isPidAlive, readRegistry, type RegistryEntry } from './registry';
import { SubagentTracker, type SubagentInfo } from './subagents';
import { readTaskProgress } from './taskList';
import { TranscriptReader, type TranscriptSummary } from './transcript';

export const POLL_MS = 2000;

export interface ClaudeSourceOptions {
  home: string;
  seenAt(recordId: string): number | undefined;
  isAlive?(pid: number): boolean;
  now?(): number;
  pollMs?: number;                // 0 disables the timer (tests call refresh())
}

const SOURCE_ID = 'claude-code';
const MAX_FIELD = 200;
const MAX_PATH = 1024;
/** A session id used in a file path: Claude Code writes UUIDs, so anything with a separator or a dot is refused. */
const PATH_SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** What is kept between refreshes for one session, once its transcript is found. */
interface Tracked { reader: TranscriptReader; subagents: SubagentTracker }

/** A registry string without control characters, cut to `max`; blank counts as unknown. */
function bounded(text: string | undefined, max = MAX_FIELD): string | undefined {
  if (text === undefined) return undefined;
  const clean = stripControl(text).trim();
  return clean === '' ? undefined : clampStart(clean, max);
}

/** The project folder name Claude Code derives from a working folder; only a hint for where to look first. */
const projectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9-]/g, '-');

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

/**
 * The record for one session. Without a transcript summary it holds only what the registry says;
 * that is also the degraded record of a session whose files could not be read.
 */
function assemble(entry: RegistryEntry, summary?: TranscriptSummary, subagents?: SubagentInfo, seenAt?: number): SessionRecord {
  const activeSubagents = subagents?.active ?? 0;
  const state = deriveState({
    registryStatus: entry.status,
    turnEnded: summary?.turnEnded ?? false,
    activeSubagents,
    subagentsBlocking: subagents?.blocking ?? false,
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
    ? [bounded(entry.waitingFor), summary?.pendingTool?.label].filter((part) => part !== undefined).join(' · ')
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
    tokens: summary && {
      main: summary.tokens,
      subagents: subagents?.tokens ?? zeroTokens(),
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

  /** Readers of the sessions whose transcript was found, by session id. */
  private readonly tracked = new Map<string, Tracked>();
  private records: SessionRecord[] = [];
  private serialised = '[]';
  private readonly listeners = new Set<() => void>();
  private running?: Promise<void>;
  private again = false;
  private timer?: ReturnType<typeof setInterval>;
  private watcher?: FSWatcher;
  private disposed = false;

  constructor(options: ClaudeSourceOptions) {
    this.home = options.home;
    this.seenAt = options.seenAt.bind(options);
    this.isAlive = options.isAlive?.bind(options) ?? isPidAlive;
    this.now = options.now?.bind(options) ?? Date.now;
    this.pollMs = options.pollMs ?? POLL_MS;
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

  /** A call made while a refresh runs shares it, and one more pass follows so the request is not lost. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running !== undefined) {
      this.again = true;
      return this.running;
    }
    this.running = this.runPasses();
    return this.running;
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
    this.listeners.clear();
    this.tracked.clear();
  }

  /** Registry changes arrive as folder events; a missing folder or a watch error leaves the timer alone to poll. */
  private watchRegistry(): void {
    try {
      const watcher = watch(join(this.home, 'sessions'), () => void this.refresh());
      watcher.on('error', () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
      });
      this.watcher = watcher;
    } catch {
      // No sessions folder yet.
    }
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
    let records: SessionRecord[];
    try {
      const entries = onePerSession(await readRegistry(this.home, this.isAlive));
      const live = new Set(entries.map((entry) => entry.sessionId));
      for (const sessionId of [...this.tracked.keys()]) {
        if (!live.has(sessionId)) this.tracked.delete(sessionId);
      }
      await this.findTranscripts(entries.filter((entry) => !this.tracked.has(entry.sessionId)));
      const now = this.now();
      records = await Promise.all(entries.map((entry) => this.build(entry, now).catch(() => assemble(entry))));
    } catch {
      return; // the registry could not be read at all: keep the last records
    }
    if (this.disposed) return;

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

  private async build(entry: RegistryEntry, now: number): Promise<SessionRecord> {
    const tracked = this.tracked.get(entry.sessionId);
    const [summary, subagents] = tracked === undefined
      ? [undefined, undefined]
      : await Promise.all([tracked.reader.refresh(), tracked.subagents.refresh(now)]);
    return assemble(entry, summary, subagents, this.seenAt(`${SOURCE_ID}:${entry.sessionId}`));
  }

  /**
   * Looks for `projects/<folder>/<sessionId>.jsonl` of sessions not found before, starting with the
   * folder named after the working folder. Found paths are kept, so this costs nothing once every
   * live session has its transcript.
   */
  private async findTranscripts(entries: RegistryEntry[]): Promise<void> {
    const wanted = entries.filter((entry) => PATH_SAFE_ID.test(entry.sessionId));
    if (wanted.length === 0) return;
    const projects = join(this.home, 'projects');
    let folders: string[];
    try {
      folders = (await readdir(projects, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }

    await Promise.all(wanted.map(async (entry) => {
      const hint = entry.cwd === undefined ? undefined : projectSlug(entry.cwd);
      const ordered = hint !== undefined && folders.includes(hint) ? [hint, ...folders.filter((f) => f !== hint)] : folders;
      for (const folder of ordered) {
        const path = join(projects, folder, `${entry.sessionId}.jsonl`);
        try {
          if (!(await stat(path)).isFile()) continue;
        } catch {
          continue;
        }
        if (this.disposed) return;
        this.tracked.set(entry.sessionId, {
          reader: new TranscriptReader(path),
          subagents: new SubagentTracker(join(projects, folder, entry.sessionId, 'subagents')),
        });
        return;
      }
    }));
  }
}
