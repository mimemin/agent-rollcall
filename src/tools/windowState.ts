// What VS Code saved of this window: the `state.vscdb` of its workspace storage. Read only.
//
// VS Code keeps there, among much else, the state of each side panel view, and with it the session the view holds
// (docs/design/open-here.md). It writes the file about once a minute, so what is read here may be that old.
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { closeQuietly, openWithNodeSqlite, type HostDatabase, type OpenDatabase } from './vscodeDb';

export const WINDOW_STATE_DB = 'state.vscdb';
/** How often the file's time is looked at. */
export const WINDOW_STATE_POLL_MS = 5000;

/** The window's state file, beside the extension's own folder in the window's storage; undefined in a window without one. */
export function windowStateDb(workspaceStorage: string | undefined): string | undefined {
  return workspaceStorage === undefined || workspaceStorage === '' ? undefined : join(dirname(workspaceStorage), WINDOW_STATE_DB);
}

const text = (value: unknown): string | undefined =>
  (typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined);

/** The saved values of `keys` (a key with no value is left out); undefined when the file could not be read. Never throws. */
export function readWindowState(
  path: string, keys: readonly string[], open: OpenDatabase = openWithNodeSqlite,
): Map<string, string> | undefined {
  const values = new Map<string, string>();
  if (keys.length === 0) return values;
  let db: HostDatabase | undefined;
  try {
    db = open(path);
    for (const row of db.rows(`SELECT key, value FROM ItemTable WHERE key IN (${keys.map(() => '?').join(', ')})`, ...keys)) {
      if (typeof row !== 'object' || row === null) continue;
      const { key, value } = row as { key?: unknown; value?: unknown };
      const saved = text(value);
      if (typeof key === 'string' && saved !== undefined) values.set(key, saved);
    }
    return values;
  } catch {
    // Not there, not this shape, or being written: not known.
    return undefined;
  } finally {
    closeQuietly(db);
  }
}

/** What was taken from the file, and when VS Code last wrote it (epoch ms); neither while there is no file. */
export interface WindowStateSnapshot<T> { value?: T; writtenAt?: number }

function modifiedAt(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

export interface WindowStateWatchOptions {
  open?: OpenDatabase;
  /** When the file was last written, or undefined when it is not there. */
  writtenAt?(path: string): number | undefined;
  pollMs?: number;
}

/**
 * Keeps what `derive` takes from the saved values of a few keys, reading the file again only when VS Code has written
 * it again. Only the derived value is kept: the raw values may hold what the user typed and not yet sent.
 */
export class WindowStateWatch<T> {
  private current: WindowStateSnapshot<T> = {};
  private timer?: ReturnType<typeof setInterval>;
  private readonly open: OpenDatabase;
  private readonly writtenAt: (path: string) => number | undefined;
  private readonly pollMs: number;

  /** `onChange(valueChanged)` hears of each new write that was read, and of the file going. */
  constructor(
    private readonly path: string | undefined,
    private readonly keys: readonly string[],
    private readonly derive: (values: ReadonlyMap<string, string>) => T,
    private readonly onChange: (valueChanged: boolean) => void,
    options: WindowStateWatchOptions = {},
  ) {
    this.open = options.open ?? openWithNodeSqlite;
    this.writtenAt = options.writtenAt ?? modifiedAt;
    this.pollMs = options.pollMs ?? WINDOW_STATE_POLL_MS;
  }

  /** Reads now and then looks every few seconds; a second call does nothing. */
  start(): void {
    if (this.timer !== undefined || this.path === undefined) return;
    this.check();
    this.timer = setInterval(() => this.check(), this.pollMs);
  }

  snapshot(): WindowStateSnapshot<T> {
    return this.current;
  }

  /**
   * Reads the file again when it was written since the last read. A read that fails keeps what was known and is tried
   * again at the next look. Never throws.
   */
  check(): WindowStateSnapshot<T> {
    if (this.path === undefined) return this.current;
    let writtenAt: number | undefined;
    try {
      writtenAt = this.writtenAt(this.path);
    } catch {
      writtenAt = undefined;
    }
    if (writtenAt === this.current.writtenAt) return this.current;
    let next: WindowStateSnapshot<T>;
    if (writtenAt === undefined) {
      next = {};
    } else {
      const values = readWindowState(this.path, this.keys, this.open);
      if (values === undefined) return this.current;
      let value: T;
      try {
        value = this.derive(values);
      } catch {
        return this.current;
      }
      next = { value, writtenAt };
    }
    const valueChanged = JSON.stringify(next.value) !== JSON.stringify(this.current.value);
    this.current = next;
    try {
      this.onChange(valueChanged);
    } catch {
      // The listener's fault is not this reader's.
    }
    return this.current;
  }

  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}
