// The extension's only persisted user state: which sessions the user has looked at ("seen"
// marks), which questions they set aside without answering ("dismissed" marks), when they stopped
// waiting on a session's background work ("waits aside" marks) and the order the cards were dragged into. Every VS Code window shares it through one
// small file in the extension's own storage. The file holds ids, timestamps and an id list
// only; record ids are opaque strings and never become part of a path.
//
// Several windows write the same file, so every write re-reads it first and merges: a seen or
// dismissed mark keeps the later timestamp, the baseline keeps the earlier one, the order is last-writer-wins.
// A window that finds the file missing one of its own marks (two writes crossed) writes again,
// so no window loses another window's mark.
import { randomBytes } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { sourceOf } from '../model/order';
import type { Disposable } from '../sources/sessionSource';

export interface UserState {
  version: 1;
  baselineAt: number;
  seen: Record<string, number>;
  /** When the user set a session's question aside. Left out of the file while there is none. */
  dismissed: Record<string, number>;
  /** When the user stopped waiting on a session's background work. Left out of the file while there is none. */
  waitsAside: Record<string, number>;
  order: string[];
}

/** Above this many stored ids of the sources it names, `prune` forgets the ones that are gone. */
const PRUNE_ABOVE = 500;
/** Safety re-read, in case `fs.watch` misses a change. */
const DEFAULT_RESYNC_MS = 3_000;
/** Watcher events arriving this close together cause one re-read. */
const WATCH_DEBOUNCE_MS = 30;
/**
 * One re-read this long after the watcher starts. On macOS a folder watcher can miss a change made in its
 * first moments (seen when another watcher of the process had just closed): without this, such a change
 * would wait for the safety re-read.
 */
const WATCH_SETTLE_MS = 250;
/** A rename onto a file another process holds open can fail on Windows: tries, and the pause before each retry. */
const ATTEMPTS = 5;
const RETRY_DELAY_MS = 25;
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** `bad`: read but not a state, so it may be replaced. `unreadable`: could not be read, so it is left alone. */
type Disk = { kind: 'ok'; state: UserState } | { kind: 'missing' } | { kind: 'bad' } | { kind: 'unreadable' };

/** A map of marks with no prototype, so ids such as `constructor` or `__proto__` are plain keys. */
const emptyMarks = (): Record<string, number> => Object.create(null) as Record<string, number>;

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isTransient = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && TRANSIENT.has(String((e as { code?: unknown }).code));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The state a file holds, or undefined when it is not a version 1 state at all. Wrong-shaped entries are dropped. */
function parseState(text: string): UserState | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1 || !isTime(r.baselineAt)) return undefined;
  const order = Array.isArray(r.order) ? uniqueIds(r.order) : [];
  return {
    version: 1, baselineAt: r.baselineAt, seen: parseMarks(r.seen), dismissed: parseMarks(r.dismissed),
    waitsAside: parseMarks(r.waitsAside), order,
  };
}

/** The id → time entries of `raw`; anything else it holds is dropped. */
function parseMarks(raw: unknown): Record<string, number> {
  const marks = emptyMarks();
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [id, at] of Object.entries(raw)) if (isTime(at)) marks[id] = at;
  }
  return marks;
}

function uniqueIds(ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
}

const sorted = (marks: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.keys(marks).sort().map((id) => [id, marks[id]])) as Record<string, number>;

/** One text per state, whatever order the marks were added in: used to compare and to write. */
function canonical(s: UserState): string {
  const unlessEmpty = (marks: Record<string, number>) => (Object.keys(marks).length > 0 ? sorted(marks) : undefined);
  return JSON.stringify({
    version: 1, baselineAt: s.baselineAt, seen: sorted(s.seen), dismissed: unlessEmpty(s.dismissed),
    waitsAside: unlessEmpty(s.waitsAside), order: s.order,
  });
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

export class UserStateStore {
  /** Before `load()`, everything counts as seen: no card claims "Your turn" from a state not read yet. */
  private state: UserState = {
    version: 1, baselineAt: Number.POSITIVE_INFINITY, seen: emptyMarks(), dismissed: emptyMarks(), waitsAside: emptyMarks(), order: [],
  };
  private readonly listeners = new Set<() => void>();
  /** Reads and writes of the file run one after another. */
  private chain: Promise<void> = Promise.resolve();
  private loading: Promise<void> | undefined;
  private disposed = false;
  private watcher: FSWatcher | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private rereadQueued = false;
  /** Bumped by `setOrder`; while it differs from `writtenOrderRev` this window's order wins over the file's. */
  private orderRev = 0;
  private writtenOrderRev = 0;
  /**
   * The ids a prune removed and no write has confirmed yet: removed again after every merge,
   * so the file's copy cannot bring them back. An id marked seen or ordered again leaves the set.
   */
  private readonly tombstones = new Set<string>();

  /**
   * `file` is `<globalStorage>/state.json`. `resyncMs` is the safety re-read interval
   * (0 turns it off); the folder watcher is what normally reports another window's write.
   */
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly resyncMs: number = DEFAULT_RESYNC_MS,
  ) {}

  /** Reads the file, creating it (and its folder) with `baselineAt = now()` on first run. Never rejects. */
  load(): Promise<void> {
    this.loading ??= this.doLoad();
    return this.loading;
  }

  /** When the user last looked at `recordId`; sessions never marked count as seen at the baseline. */
  seenAt(recordId: string): number {
    return this.state.seen[recordId] ?? this.state.baselineAt;
  }

  /**
   * Records that `recordId` was seen at `at`. A time not later than `seenAt(recordId)` changes nothing.
   * Like every change, it waits for `load()` (starting it if nobody did), so it never writes a baseline not yet read.
   */
  async markSeen(recordId: string, at: number): Promise<void> {
    await this.load();
    if (this.disposed || !isTime(at) || at <= this.seenAt(recordId)) return;
    this.state.seen[recordId] = at;
    this.tombstones.delete(recordId);
    this.fire();
    await this.enqueue(() => this.sync('write'));
  }

  /** When the user last set `recordId`'s question aside; undefined when they never did. */
  dismissedAt(recordId: string): number | undefined {
    return this.state.dismissed[recordId];
  }

  /** Records that the user set `recordId`'s question aside at `at`. A time not later than the stored one changes nothing. */
  async markDismissed(recordId: string, at: number): Promise<void> {
    await this.addMark(() => this.state.dismissed, recordId, at);
  }

  /** When the user last stopped waiting on `recordId`'s background work; undefined when they never did. */
  waitsAsideAt(recordId: string): number | undefined {
    return this.state.waitsAside[recordId];
  }

  /** Records that the user stopped waiting on the work `recordId` had running at `at`. A time not later than the stored one changes nothing. */
  async markWaitsAside(recordId: string, at: number): Promise<void> {
    await this.addMark(() => this.state.waitsAside, recordId, at);
  }

  private async addMark(marks: () => Record<string, number>, recordId: string, at: number): Promise<void> {
    await this.load();
    const stored = marks()[recordId];
    if (this.disposed || !isTime(at) || (stored !== undefined && at <= stored)) return;
    marks()[recordId] = at;
    this.tombstones.delete(recordId);
    this.fire();
    await this.enqueue(() => this.sync('write'));
  }

  order(): string[] {
    return [...this.state.order];
  }

  async setOrder(ids: string[]): Promise<void> {
    await this.load();
    const order = uniqueIds(ids);
    if (this.disposed || sameIds(order, this.state.order)) return;
    this.state.order = order;
    for (const id of order) this.tombstones.delete(id);
    this.orderRev++;
    this.fire();
    await this.enqueue(() => this.sync('write'));
  }

  /**
   * Forgets every id not in `liveIds` whose source is one of `sources` (`<source>:…`), but only once more than
   * 500 ids of those sources are stored. The ids of any other source are neither forgotten nor counted.
   */
  async prune(liveIds: string[], sources: string[]): Promise<void> {
    await this.load();
    if (this.disposed) return;
    const named = new Set(sources);
    const stored = new Set([
      ...Object.keys(this.state.seen), ...Object.keys(this.state.dismissed), ...Object.keys(this.state.waitsAside), ...this.state.order,
    ]);
    const candidates = [...stored].filter((id) => named.has(sourceOf(id)));
    if (candidates.length <= PRUNE_ABOVE) return;
    const live = new Set(liveIds);
    for (const id of candidates) if (!live.has(id)) this.tombstones.add(id);
    const orderBefore = this.state.order.length;
    if (this.bury()) this.fire();
    if (this.state.order.length !== orderBefore) this.orderRev++; // the shorter order is this window's to write
    await this.enqueue(() => this.sync('write'));
  }

  /** Fires once per change of the state, whether this window made it or another window's write brought it. */
  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Stops watching the file. Later calls change nothing and fire nothing. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.watcher?.close();
    this.watcher = undefined;
    clearInterval(this.interval);
    clearTimeout(this.debounce);
    clearTimeout(this.settle);
  }

  private async doLoad(): Promise<void> {
    if (this.disposed) return;
    await mkdir(dirname(this.file), { recursive: true }).catch(() => undefined);
    await this.enqueue(() => this.sync('load'));
    if (!this.disposed) this.startWatching();
  }

  private startWatching(): void {
    const name = basename(this.file);
    try {
      this.watcher = watch(dirname(this.file), (_event, changed) => {
        if (changed === null || changed === name) this.scheduleReread();
      });
      this.watcher.on('error', () => {
        this.watcher?.close(); // the safety re-read carries on alone
        this.watcher = undefined;
      });
      this.settle = setTimeout(() => this.queueReread(), WATCH_SETTLE_MS);
      this.settle.unref();
    } catch {
      this.watcher = undefined;
    }
    if (this.resyncMs > 0) {
      this.interval = setInterval(() => this.queueReread(), this.resyncMs);
      this.interval.unref();
    }
  }

  private scheduleReread(): void {
    if (this.disposed || this.debounce !== undefined) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.queueReread();
    }, WATCH_DEBOUNCE_MS);
  }

  private queueReread(): void {
    if (this.disposed || this.rereadQueued) return;
    this.rereadQueued = true;
    void this.enqueue(() => {
      this.rereadQueued = false;
      return this.disposed ? Promise.resolve() : this.sync('reread');
    });
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(step).catch(() => undefined);
    return this.chain;
  }

  /**
   * Reads the file, merges it into memory and writes memory back when the file lacks any of it.
   * Only a missing file or one that was read and is not a state gets replaced without a merge;
   * `load` starts a fresh baseline for those. A file that cannot be read is never written over
   * (a merge is impossible): memory keeps the change and the next re-read or change tries again.
   * `reread` also leaves a file that is not a state alone, since it may be mid-replace.
   */
  private async sync(mode: 'load' | 'write' | 'reread'): Promise<void> {
    const disk = await this.readDisk();
    if (disk.kind !== 'ok' && mode === 'reread') return;
    const before = canonical(this.state);
    if (disk.kind === 'ok') this.merge(disk.state);
    else if (mode === 'load') this.state.baselineAt = Math.min(this.state.baselineAt, this.now());
    this.bury();
    const text = canonical(this.state);
    if (text !== before) this.fire();
    if (disk.kind === 'unreadable') return;

    const orderRev = this.orderRev;
    const buried = [...this.tombstones];
    if (disk.kind !== 'ok' || canonical(disk.state) !== text) {
      if (!(await this.writeText(text))) return; // memory stays right; the next write or re-read tries again
    }
    this.writtenOrderRev = Math.max(this.writtenOrderRev, orderRev);
    for (const id of buried) this.tombstones.delete(id);
  }

  private merge(disk: UserState): void {
    const s = this.state;
    s.baselineAt = Math.min(s.baselineAt, disk.baselineAt);
    for (const [mine, theirs] of [[s.seen, disk.seen], [s.dismissed, disk.dismissed], [s.waitsAside, disk.waitsAside]] as const) {
      for (const [id, at] of Object.entries(theirs)) {
        const own: number | undefined = mine[id];
        if (own === undefined || own < at) mine[id] = at;
      }
    }
    if (this.orderRev === this.writtenOrderRev) s.order = [...disk.order];
  }

  /** Removes the tombstoned ids from memory again. True when something was removed. */
  private bury(): boolean {
    if (this.tombstones.size === 0) return false;
    let removed = false;
    for (const id of this.tombstones) {
      for (const marks of [this.state.seen, this.state.dismissed, this.state.waitsAside]) {
        if (id in marks) {
          delete marks[id];
          removed = true;
        }
      }
    }
    const order = this.state.order.filter((id) => !this.tombstones.has(id));
    if (order.length !== this.state.order.length) {
      this.state.order = order;
      removed = true;
    }
    return removed;
  }

  private async readDisk(): Promise<Disk> {
    for (let attempt = 1; ; attempt++) {
      try {
        const state = parseState(await readFile(this.file, 'utf8'));
        return state === undefined ? { kind: 'bad' } : { kind: 'ok', state };
      } catch (e) {
        if ((e as { code?: unknown }).code === 'ENOENT') return { kind: 'missing' };
        if (!isTransient(e) || attempt >= ATTEMPTS) return { kind: 'unreadable' };
        await pause(RETRY_DELAY_MS * attempt);
      }
    }
  }

  /** Writes a temp file in the same folder and renames it over the state file. False when it gave up; never rejects. */
  private async writeText(text: string): Promise<boolean> {
    const temp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, text, 'utf8');
      for (let attempt = 1; ; attempt++) {
        try {
          await rename(temp, this.file);
          return true;
        } catch (e) {
          if (!isTransient(e) || attempt >= ATTEMPTS) throw e;
          await pause(RETRY_DELAY_MS * attempt);
        }
      }
    } catch {
      await unlink(temp).catch(() => undefined);
      return false;
    }
  }

  private fire(): void {
    if (this.disposed) return;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // one listener's fault never stops the others or a write
      }
    }
  }
}
