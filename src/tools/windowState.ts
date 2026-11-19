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

/** The saved values of `keys`; empty when the file cannot be read. Never throws. */
export function readWindowState(path: string, keys: readonly string[], open: OpenDatabase = openWithNodeSqlite): Map<string, string> {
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
  } catch {
    // Not there, not this shape, or being written: not known.
  } finally {
    closeQuietly(db);
  }
  return values;
}

/** The values as last read, and when VS Code last wrote the file (epoch ms); no time while there is no file. */
export interface WindowStateSnapshot { values: ReadonlyMap<string, string>; writtenAt?: number }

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

/** Keeps the saved values of a few keys, reading the file again only when VS Code has written it again. */
export class WindowStateWatch {
  private current: WindowStateSnapshot = { values: new Map() };
  private timer?: ReturnType<typeof setInterval>;
  private readonly open: OpenDatabase;
  private readonly writtenAt: (path: string) => number | undefined;
  private readonly pollMs: number;

  constructor(
    private readonly path: string | undefined,
    private readonly keys: readonly string[],
    private readonly onChange: () => void,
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

  snapshot(): WindowStateSnapshot {
    return this.current;
  }

  /** Reads the file again when it was written since the last read; the listener hears of each new read. Never throws. */
  check(): WindowStateSnapshot {
    if (this.path === undefined) return this.current;
    let writtenAt: number | undefined;
    try {
      writtenAt = this.writtenAt(this.path);
    } catch {
      writtenAt = undefined;
    }
    if (writtenAt === this.current.writtenAt) return this.current;
    this.current = writtenAt === undefined ? { values: new Map() } : { values: readWindowState(this.path, this.keys, this.open), writtenAt };
    try {
      this.onChange();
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
