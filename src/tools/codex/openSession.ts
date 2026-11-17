// Whether a Codex session can be opened from this window, and opening it. Pure; no VS Code import.
//
// The Codex extension has no command that shows a given conversation: opening a session of the
// extension opens its side bar, which shows whichever conversation the user had there
// (docs/design/codex-internals.md, "The VS Code extension"). A terminal session cannot be matched
// to a terminal of this window yet. Nothing here starts a process.
import type { SessionRecord } from '../../model/sessionRecord';
import { fill, type Strings } from '../../view/strings';
import type { OpenCheck } from '../tool';
import { isInAnyFolder } from '../folders';

export const CODEX_EXTENSION_ID = 'openai.chatgpt';
export const OPEN_SIDEBAR_COMMAND = 'chatgpt.openSidebar';
/** The originator of a session the Codex extension started. */
const EXTENSION_ORIGINATOR = 'codex_vscode';
/** The originator of a session of the terminal UI. */
const TERMINAL_ORIGINATOR = 'codex-tui';

export type CodexOpenCheck =
  | { canOpen: true }
  | { canOpen: false; reason: 'terminalNotMatched' | 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };

export function checkCanOpen(
  record: Pick<SessionRecord, 'entrypoint' | 'cwd'>,
  workspaceFolders: string[],
  extensionInstalled: boolean,
  platform: NodeJS.Platform,
): CodexOpenCheck {
  if (record.entrypoint === TERMINAL_ORIGINATOR) return { canOpen: false, reason: 'terminalNotMatched' };
  if (record.entrypoint !== EXTENSION_ORIGINATOR) return { canOpen: false, reason: 'notVsCodeSession' };
  if (!extensionInstalled) return { canOpen: false, reason: 'extensionMissing' };
  if (!isInAnyFolder(record.cwd, workspaceFolders, platform)) return { canOpen: false, reason: 'otherWindow' };
  return { canOpen: true };
}

/** The check as the panel shows it: the reason a sentence in `strings`. */
export function describeCheck(check: CodexOpenCheck, strings: Strings, toolName: string): OpenCheck {
  if (check.canOpen) return check;
  const reason = check.reason === 'extensionMissing' ? fill(strings['open.extensionMissing'], toolName) : strings[`open.${check.reason}`];
  return { canOpen: false, reason };
}

export interface OpenEffects {
  markSeen(recordId: string): void;
  check(record: SessionRecord): OpenCheck;
  exec(command: string): Thenable<unknown>;
  inform(message: string): void;
  warn(message: string): void;
  failedText(title: string): string;
}

/** Marks the record seen, then opens the Codex side bar when this window can, or says why it cannot. Never rejects. */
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
    await effects.exec(OPEN_SIDEBAR_COMMAND);
  } catch {
    effects.warn(effects.failedText(record.title ?? record.sessionId.slice(0, 8)));
  }
}
