// Which VS Code windows are open, and on what: every window writes one small file about itself in the
// extension's own storage and refreshes it while it lives. Nothing else says which window has which folder
// open. A second file per window carries a request from another window: "show this record".
//
// The files hold a path, the window's folders, its name and two times; a request holds a record id and a
// time. A file that cannot be read or is not such a file is no window.
import { createHash, randomBytes } from 'node:crypto';
import { unlinkSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Disposable } from '../sources/sessionSource';
import { comparable } from '../tools/folders';

/** How often a window says it is still there. */
export const REFRESH_MS = 5_000;
/** A window that has not said so for this long is gone. */
export const STALE_MS = 15_000;
/** A request older than this is dropped: the user has moved on. */
export const REQUEST_MS = 10_000;
/** Watcher events arriving this close together cause one read. */
const WATCH_DEBOUNCE_MS = 30;
/** Longest record id a request may carry, as the webview protocol has it. */
const MAX_ID = 300;

const ENTRY_SUFFIX = '.json';
const REQUEST_SUFFIX = '.open.json';

/** What a window says about itself. */
export interface WindowSelf {
  /** What reaches the window when it is opened: its folder, or its saved workspace file. */
  target: string;
  /** The window's folders on disk. */
  folders: string[];
  /** The window's name as VS Code shows it. */
  name: string;
}

export interface WindowEntry extends WindowSelf {
  /** `target` as compared: one window, however its path is spelled. */
  key: string;
  /** When the window registered, epoch ms. */
  since: number;
  /** When it last said it is there, epoch ms. */
  at: number;
}

export interface RegistryOptions {
  now?: () => number;
  /** The refresh interval; 0 turns the timer off. */
  refreshMs?: number;
  platform?: NodeJS.Platform;
}

/**
 * Whether a window that last said it is there at `entry.at` still counts at `now`. A time ahead of the
 * clock by as much is no sign of life either: such a file would otherwise never go stale.
 */
export const isFresh = (entry: { at: number }, now: number): boolean => Math.abs(now - entry.at) < STALE_MS;

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(text);
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const fileOf = (key: string): string => createHash('sha1').update(key).digest('hex');

export class WindowRegistry {
  private readonly now: () => number;
  private readonly refreshMs: number;
  private readonly platform: NodeJS.Platform;
  private self: WindowSelf | undefined;
  private key: string | undefined;
  private since = 0;
  private list: WindowEntry[] = [];
  private shape = '[]';
  private readonly changeListeners = new Set<() => void>();
  private readonly requestListeners = new Set<(recordId: string) => void>();
  /** Writes and reads of the folder run one after another, so a request is taken once. */
  private chain: Promise<void> = Promise.resolve();
  private watcher: FSWatcher | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private started = false;

  /** `dir` is `<globalStorage>/windows`; it is created when the registry starts. */
  constructor(private readonly dir: string, options: RegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.refreshMs = options.refreshMs ?? REFRESH_MS;
    this.platform = options.platform ?? process.platform;
  }

  /** This window's key; undefined when it has no target, and before `start`. */
  get selfKey(): string | undefined {
    return this.key;
  }

  /**
   * Registers `self` (undefined: read only), reads, and keeps both fresh. A later call describes the window
   * anew (its folders changed): its entry is rewritten, and one under another target is deleted. Never rejects.
   */
  async start(self: WindowSelf | undefined): Promise<void> {
    if (this.disposed) return;
    const before = this.key;
    this.self = self;
    this.key = self === undefined ? undefined : comparable(self.target, this.platform);
    if (before !== undefined && before !== this.key) {
      await unlink(join(this.dir, fileOf(before) + ENTRY_SUFFIX)).catch(() => undefined);
    }
    if (this.started) return this.refresh();
    this.started = true;
    this.since = this.now();
    await mkdir(this.dir, { recursive: true }).catch(() => undefined);
    await this.refresh();
    if (this.disposed) return;
    try {
      this.watcher = watch(this.dir, () => this.onWatch());
      // A watcher that dies is covered by the refresh timer.
      this.watcher.on('error', () => undefined);
    } catch {
      // No watcher: the refresh timer alone keeps the list.
    }
    if (this.refreshMs > 0) {
      this.interval = setInterval(() => void this.refresh(), this.refreshMs);
      this.interval.unref?.();
    }
  }

  /** The fresh entries as last read, this window's included, by `since` then `key`. */
  windows(): WindowEntry[] {
    return this.list;
  }

  /** Fires when the list (which windows, their names and folders) changed; a refreshed `at` alone fires nothing. */
  onDidChange(listener: () => void): Disposable {
    this.changeListeners.add(listener);
    return { dispose: () => void this.changeListeners.delete(listener) };
  }

  /** Fires with a record id another window asked this one to show. */
  onDidRequest(listener: (recordId: string) => void): Disposable {
    this.requestListeners.add(listener);
    return { dispose: () => void this.requestListeners.delete(listener) };
  }

  /** Asks the window `key` to show `recordId`. Never rejects. */
  request(key: string, recordId: string): Promise<void> {
    return this.queue(() => this.write(join(this.dir, fileOf(key) + REQUEST_SUFFIX), { id: recordId, at: this.now() }));
  }

  /** Writes this window's entry and reads the folder now. Never rejects. */
  refresh(): Promise<void> {
    return this.queue(async () => {
      if (this.self !== undefined && this.key !== undefined) {
        await this.write(join(this.dir, fileOf(this.key) + ENTRY_SUFFIX), { ...this.self, since: this.since, at: this.now() });
      }
      await this.read();
    });
  }

  /** Stops, and deletes this window's entry. A second call does nothing. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.interval !== undefined) clearInterval(this.interval);
    if (this.debounce !== undefined) clearTimeout(this.debounce);
    this.watcher?.close();
    this.changeListeners.clear();
    this.requestListeners.clear();
    if (this.key === undefined) return;
    try {
      unlinkSync(join(this.dir, fileOf(this.key) + ENTRY_SUFFIX));
    } catch {
      // Left behind, it goes stale by itself.
    }
  }

  private onWatch(): void {
    if (this.disposed) return;
    if (this.debounce !== undefined) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      // A read only: a write here would answer every window's write with one more.
      void this.queue(() => this.read());
    }, WATCH_DEBOUNCE_MS);
  }

  /** Runs `step` after the steps before it; nothing after `dispose`. A step that fails costs that step only. */
  private queue(step: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.disposed) return;
      try {
        await step();
      } catch {
        // The next refresh tries again.
      }
    });
    return this.chain;
  }

  /** Writes `value` to `file` through a temporary file, so no reader sees half of it. */
  private async write(file: string, value: object): Promise<void> {
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(value), 'utf8');
      await rename(temp, file);
      // Disposed while the disk was busy: `dispose` has already deleted the entry, so this one goes too.
      if (this.disposed) await unlink(file).catch(() => undefined);
    } catch {
      await unlink(temp).catch(() => undefined);
    }
  }

  private async read(): Promise<void> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const found = new Map<string, WindowEntry>();
    for (const name of names) {
      if (!name.endsWith(ENTRY_SUFFIX) || name.endsWith(REQUEST_SUFFIX)) continue;
      const entry = await this.readEntry(join(this.dir, name));
      if (entry !== undefined && isFresh(entry, this.now())) found.set(entry.key, entry);
    }
    if (this.disposed) return;
    this.list = [...found.values()].sort((a, b) => a.since - b.since || a.key.localeCompare(b.key));
    const shape = JSON.stringify(this.list.map((w) => [w.key, w.target, w.name, w.folders, w.since]));
    if (shape !== this.shape) {
      this.shape = shape;
      for (const listener of [...this.changeListeners]) listener();
    }
    if (this.key !== undefined && names.includes(fileOf(this.key) + REQUEST_SUFFIX)) await this.takeRequest(this.key);
  }

  private async readEntry(file: string): Promise<WindowEntry | undefined> {
    const raw = parse(await readFile(file, 'utf8').catch(() => ''));
    if (raw === undefined || !isText(raw.target) || typeof raw.name !== 'string' || !isTime(raw.since) || !isTime(raw.at)) return undefined;
    if (!Array.isArray(raw.folders) || !raw.folders.every((folder): folder is string => typeof folder === 'string')) return undefined;
    return {
      key: comparable(raw.target, this.platform), target: raw.target, folders: [...raw.folders], name: raw.name,
      since: raw.since, at: raw.at,
    };
  }

  /** Reads the request left for this window and deletes it; a fresh, well-formed one is handed on. */
  private async takeRequest(key: string): Promise<void> {
    const file = join(this.dir, fileOf(key) + REQUEST_SUFFIX);
    const raw = parse(await readFile(file, 'utf8').catch(() => ''));
    await unlink(file).catch(() => undefined);
    if (raw === undefined || !isText(raw.id) || raw.id.length > MAX_ID || !isTime(raw.at)) return;
    if (this.now() - raw.at > REQUEST_MS || this.disposed) return;
    for (const listener of [...this.requestListeners]) listener(raw.id);
  }
}
