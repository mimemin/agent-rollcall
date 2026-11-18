// Whether a Copilot session can be opened from this window, and opening it. Pure; no VS Code import.
//
// A Chat view session opens as a chat tab from its `copilotcli:` address (docs/design/copilot-internals.md,
// "Opening a session"). A terminal session is shown in its terminal when the matcher found that terminal in
// this window. Nothing here sends a message or starts a process.
import type { SessionRecord } from '../../model/sessionRecord';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../sources/copilot/paths';
import { fill, type Strings } from '../../view/strings';
import { isInAnyFolder } from '../folders';
import type { OpenCheck } from '../tool';

export const COPILOT_EXTENSION_ID = 'GitHub.copilot-chat';
/** The address scheme of a Copilot session in VS Code's chat. */
export const SESSION_SCHEME = 'copilotcli';

export type CopilotOpenCheck =
  | { canOpen: true }
  | { canOpen: false; reason: 'terminalNotMatched' | 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };

/** True for a session of `copilot` in a terminal. */
export const isTerminalSession = (record: Pick<SessionRecord, 'entrypoint'>): boolean => record.entrypoint === TERMINAL_CLIENT;

/** `terminalFound`: whether this window has the terminal a terminal session runs in. */
export function checkCanOpen(
  record: Pick<SessionRecord, 'entrypoint' | 'cwd'>,
  workspaceFolders: string[],
  extensionInstalled: boolean,
  platform: NodeJS.Platform,
  terminalFound = false,
): CopilotOpenCheck {
  if (isTerminalSession(record)) return terminalFound ? { canOpen: true } : { canOpen: false, reason: 'terminalNotMatched' };
  if (record.entrypoint !== CHAT_CLIENT) return { canOpen: false, reason: 'notVsCodeSession' };
  if (!extensionInstalled) return { canOpen: false, reason: 'extensionMissing' };
  if (!isInAnyFolder(record.cwd, workspaceFolders, platform)) return { canOpen: false, reason: 'otherWindow' };
  return { canOpen: true };
}

/** The check as the panel shows it: the reason a sentence in `strings`. */
export function describeCheck(check: CopilotOpenCheck, strings: Strings, toolName: string): OpenCheck {
  if (check.canOpen) return check;
  const reason = check.reason === 'extensionMissing' ? fill(strings['open.extensionMissing'], toolName) : strings[`open.${check.reason}`];
  return { canOpen: false, reason };
}

export interface OpenEffects {
  markSeen(recordId: string): void;
  check(record: SessionRecord): OpenCheck;
  /** Opens the session's chat tab. */
  openChat(sessionId: string): Thenable<unknown>;
  /** Shows the terminal the session runs in; false when it is not known (any more). */
  showTerminal(record: SessionRecord): boolean;
  inform(message: string): void;
  warn(message: string): void;
  failedText(title: string): string;
}

/** Marks the record seen, then shows its terminal or its chat tab when this window can, or says why it cannot. Never rejects. */
export async function openRecord(record: SessionRecord, effects: OpenEffects): Promise<void> {
  try {
    effects.markSeen(record.id);
  } catch {
    // Opening goes on without the mark.
  }
  const failed = (): void => effects.warn(effects.failedText(record.title ?? record.sessionId.slice(0, 8)));
  try {
    const check = effects.check(record);
    if (!check.canOpen) {
      effects.inform(check.reason);
      return;
    }
    if (isTerminalSession(record)) {
      if (!effects.showTerminal(record)) failed();
      return;
    }
    await effects.openChat(record.sessionId);
  } catch {
    failed();
  }
}
