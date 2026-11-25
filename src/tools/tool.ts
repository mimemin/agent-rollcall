// What the extension asks of one AI tool while it runs: its records, its status, and opening or forgetting a session.
// Types only; the VS Code import is a type, so code that uses these stays free of the VS Code API.
import type * as vscode from 'vscode';
import type { SessionRecord } from '../model/sessionRecord';
import type { FormatStatus } from '../sources/formatNotes';
import type { Disposable } from '../sources/sessionSource';
import type { Strings } from '../view/strings';
import type { PanelView } from './sidePanels';
import type { ToolInfo } from './toolInfo';

/**
 * Whether this window can open a session; `reason` is a sentence for the user, already in their language.
 * `label` names what opening does when it is not "Go to session", already in the user's language.
 */
export type OpenCheck = { canOpen: true; label?: string } | { canOpen: false; reason: string };

export interface ToolStatus {
  /** False once the tool's data folder was looked for and is not there; true before that. */
  homeFound: boolean;
  /** True once the first read finished, or there is no folder to read. */
  loaded: boolean;
  /** Shapes the tool's files were expected to have and did not, with the newest tool version seen. Left out while every shape fitted. */
  format?: FormatStatus;
}

/**
 * After `dispose()`, `start()`, `refresh()` and `checkHome()` do nothing: no read, no event, nothing left to dispose.
 */
export interface Tool {
  readonly info: ToolInfo;
  /** Reads its settings and starts reading; a second call replaces the first run. Never throws. */
  start(): void;
  /** Reads now and looks for the data folder again. Never rejects. */
  refresh(): Promise<void>;
  /** Looks for the data folder again. Never rejects. */
  checkHome(): Promise<void>;
  /** The records as last read. Never throws. */
  getRecords(): SessionRecord[];
  /** Never throws. */
  status(): ToolStatus;
  /** Fires when the records, the status, what this window can open or what it has open changed. */
  onDidChange(listener: () => void): Disposable;
  /** Whether this window can open the record, and if not why, in `strings`. Never throws. */
  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck;
  /**
   * Whether this window has the session open now: in the tab or the terminal in front, or in a side panel. True
   * only when that is known, since a wrong mark is worse than none. Never throws.
   */
  isOpenHere(record: SessionRecord): boolean;
  /** Marks the record seen, then opens it or tells the user why it cannot. Starts no process. Never rejects. */
  open(record: SessionRecord): Promise<void>;
  /** The × on a card. True when the tool handled it (a closed session it forgets). Never throws. */
  dismiss(record: SessionRecord): boolean;
  /**
   * Whether a settings change needs `start()` again. `affects` takes the bare key the tool also reads with
   * `ToolHost.setting`; the host adds the extension's section. Never throws.
   */
  affectedBy(affects: (key: string) => boolean): boolean;
  /** Stops reading and drops every subscription and listener; a second call does nothing. */
  dispose(): void;
}

/**
 * What the extension gives every tool. Every tool gets the same `context` and `storage`, unprefixed: a tool
 * prefixes every workspace-state key, every global-state key and every file it writes in `storage` with its
 * own id, so no two tools share one. Only the keys and files an earlier version already wrote keep their names.
 */
export interface ToolHost {
  context: vscode.ExtensionContext;
  /** The extension's global storage folder; it exists. */
  storage: string;
  seenAt(recordId: string): number | undefined;
  dismissedAt(recordId: string): number | undefined;
  /** When the user stopped waiting on the record's background work; undefined = never. */
  waitsAsideAt(recordId: string): number | undefined;
  markSeen(recordId: string): void;
  /** `agentRollcall.<key>`. */
  setting<T>(key: string): T | undefined;
  /**
   * Which side panel containers this window shows, shared by the tools; left out where it cannot be known, and then
   * a side panel session counts as shown.
   */
  panels?: PanelView;
}

export interface ToolFactory {
  readonly info: ToolInfo;
  /** The tool is on unless `agentRollcall.<settingsKey>.enabled` is false. */
  readonly settingsKey: string;
  create(host: ToolHost): Tool;
}
