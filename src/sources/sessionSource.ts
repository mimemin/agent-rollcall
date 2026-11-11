// What the panel knows about a tool: a source of session records and change events.
// The panel, status bar and storage see only this interface, never a tool's own files.
import type { SessionRecord } from '../model/sessionRecord';

export interface Disposable { dispose(): void }

export interface SessionSource {
  /** The `source` of every record this source produces, e.g. 'claude-code'. */
  readonly id: string;
  /** Reads once, then keeps the records up to date until `dispose()`. */
  start(): Promise<void>;
  /** Reads now. Never rejects; an overlapping call shares the read already running. */
  refresh(): Promise<void>;
  /** The records as last published. */
  getRecords(): SessionRecord[];
  /** Called whenever the records differ from the previous ones: during or after a refresh, or when background work completes. */
  onDidChange(listener: () => void): Disposable;
  /** Stops watching; later calls to `refresh()` and `start()` do nothing. */
  dispose(): void;
}
