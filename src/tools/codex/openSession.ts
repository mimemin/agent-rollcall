// Whether a Codex session can be opened from this window, and opening it. Pure; no VS Code import.
//
// The Codex extension has no command that shows a given conversation: opening a session of the
// extension opens its side bar, which shows whichever conversation the user had there
// (docs/design/codex-internals.md, "The VS Code extension"). A terminal session is shown in its
// terminal when `TerminalMatcher` found that terminal in this window. Nothing here starts a process.
import type { SessionRecord } from '../../model/sessionRecord';
import { fill, type Strings } from '../../view/strings';
import type { OpenCheck } from '../tool';
import { isInAnyFolder, isSamePath } from '../folders';

export const CODEX_EXTENSION_ID = 'openai.chatgpt';
export const OPEN_SIDEBAR_COMMAND = 'chatgpt.openSidebar';
/** The originator of a session the Codex extension started. */
const EXTENSION_ORIGINATOR = 'codex_vscode';
/** The originator of a session of the terminal UI. */
const TERMINAL_ORIGINATOR = 'codex-tui';

export type CodexOpenCheck =
  | { canOpen: true }
  | { canOpen: false; reason: 'terminalNotMatched' | 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };

/** True for a session of the terminal UI. */
export const isTerminalSession = (record: Pick<SessionRecord, 'entrypoint'>): boolean => record.entrypoint === TERMINAL_ORIGINATOR;

/** `terminalFound`: whether this window has the terminal a terminal session runs in. */
export function checkCanOpen(
  record: Pick<SessionRecord, 'entrypoint' | 'cwd'>,
  workspaceFolders: string[],
  extensionInstalled: boolean,
  platform: NodeJS.Platform,
  terminalFound = false,
): CodexOpenCheck {
  if (isTerminalSession(record)) return terminalFound ? { canOpen: true } : { canOpen: false, reason: 'terminalNotMatched' };
  if (record.entrypoint !== EXTENSION_ORIGINATOR) return { canOpen: false, reason: 'notVsCodeSession' };
  if (!extensionInstalled) return { canOpen: false, reason: 'extensionMissing' };
  if (!isInAnyFolder(record.cwd, workspaceFolders, platform)) return { canOpen: false, reason: 'otherWindow' };
  return { canOpen: true };
}

/** The check as the panel shows it: the reason a sentence in `strings`. */
export function describeCheck(
  check: CodexOpenCheck, strings: Strings, toolName: string, record?: Pick<SessionRecord, 'entrypoint'>,
): OpenCheck {
  if (check.canOpen) {
    // The side bar shows whichever conversation the user had there: the action says what it opens.
    return record !== undefined && !isTerminalSession(record) ? { canOpen: true, label: fill(strings['action.openSidebar'], toolName) } : check;
  }
  const reason = check.reason === 'extensionMissing' ? fill(strings['open.extensionMissing'], toolName) : strings[`open.${check.reason}`];
  return { canOpen: false, reason };
}

/**
 * Whether a session was started at the root of one of `folders`. The Codex side panel starts its sessions in the
 * window's folder; a session in a folder below it is another window's, opened on that subfolder.
 */
export function atFolderRoot(record: Pick<SessionRecord, 'cwd'>, folders: readonly string[], platform: NodeJS.Platform): boolean {
  const cwd = record.cwd;
  return cwd !== undefined && cwd !== '' && folders.some((folder) => folder !== '' && isSamePath(cwd, folder, platform));
}

/**
 * The session the Codex side panel of this window holds. Codex keeps one session loaded there, so it is the only
 * live session that `canOpen` takes and that is not a terminal's; with several, or none, it is not known. `canOpen`
 * should take only this window's own: Codex's files do not say which window a session is in.
 */
export function sidebarSession<R extends Pick<SessionRecord, 'id' | 'entrypoint'>>(records: readonly R[], canOpen: (record: R) => boolean): string | undefined {
  const here = records.filter((record) => !isTerminalSession(record) && canOpen(record));
  return here.length === 1 ? here[0]?.id : undefined;
}

export interface OpenEffects {
  markSeen(recordId: string): void;
  check(record: SessionRecord): OpenCheck;
  exec(command: string): Thenable<unknown>;
  /** Shows the terminal the session runs in; false when it is not known (any more). */
  showTerminal(record: SessionRecord): boolean;
  inform(message: string): void;
  warn(message: string): void;
  failedText(title: string): string;
}

/** Marks the record seen, then shows its terminal or the Codex side bar when this window can, or says why it cannot. Never rejects. */
export async function openRecord(record: SessionRecord, effects: OpenEffects): Promise<void> {
  try {
    effects.markSeen(record.id);
  } catch {
    // Opening goes on without the mark.
  }
  const check = effects.check(record);
  if (!check.canOpen) {
    effects.inform(check.reason);
    return;
  }
  try {
    if (isTerminalSession(record)) {
      if (!effects.showTerminal(record)) effects.warn(effects.failedText(record.title ?? record.sessionId.slice(0, 8)));
      return;
    }
    await effects.exec(OPEN_SIDEBAR_COMMAND);
  } catch {
    effects.warn(effects.failedText(record.title ?? record.sessionId.slice(0, 8)));
  }
}
