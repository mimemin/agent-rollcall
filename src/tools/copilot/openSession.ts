// Whether a Copilot session can be opened from this window, and opening it. Pure; no VS Code import.
//
// A Chat view session is shown as the session VS Code's agent host has for it, by the link VS Code's own opener
// takes: that shows it in its chat tab when it has one, else in the Chat view (docs/design/copilot-internals.md,
// "Opening a session"). It is never opened under its id on disk, which starts a second copy of it. A terminal
// session is shown in its terminal when the matcher found that terminal in this window. Nothing here sends a
// message or starts a process.
import type { SessionRecord } from '../../model/sessionRecord';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../sources/copilot/paths';
import { fill, type Strings } from '../../view/strings';
import { isInAnyFolder } from '../folders';
import type { OpenCheck } from '../tool';

export const COPILOT_EXTENSION_ID = 'GitHub.copilot-chat';
/** Brings the Chat view forward and leaves the session it shows as it is. */
export const CHAT_VIEW_FOCUS_COMMAND = 'workbench.panel.chat.view.copilot.focus';
/** The session picker in the Chat view's title. A pick there opens the session the way the Chat view's own list does. */
export const PICK_SESSION_COMMAND = 'workbench.action.chat.pickAgentSession';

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

/** What showing a Chat view session needs of the window. */
export interface ChatPlaces {
  /** The link to the session VS Code's agent host has for the session on disk; undefined when VS Code's records name none. */
  hostLink(sessionId: string): string | undefined;
  /** Opens a link the way VS Code opens one clicked in its window. */
  openLink(link: string): Thenable<unknown>;
  showChatView(): Thenable<unknown>;
  /** Opens the Chat view's session picker. */
  pickSession(): Thenable<unknown>;
}

/**
 * Shows a session where the user has it: VS Code's own opener takes the link of its agent-host session and shows
 * the chat tab the session has, else the Chat view. Nothing is reopened or moved on the way, so a confirmation the
 * session is waiting on stays.
 *
 * Without a link (VS Code's records name no session, or cannot be read) the Chat view comes forward with its session
 * picker open, for the user to pick it. Rejects only when not even the Chat view could be shown.
 */
export async function openChatSession(record: Pick<SessionRecord, 'sessionId'>, places: ChatPlaces): Promise<void> {
  try {
    const link = places.hostLink(record.sessionId);
    if (link !== undefined) {
      await places.openLink(link);
      return;
    }
  } catch {
    // The picker below still reaches the session.
  }
  await places.showChatView();
  try {
    await places.pickSession();
  } catch {
    // The Chat view is in front, and its list holds the session.
  }
}

export interface OpenEffects {
  markSeen(recordId: string): void;
  check(record: SessionRecord): OpenCheck;
  /** Shows the session in its chat tab or in the Chat view. */
  openChat(record: SessionRecord): Thenable<unknown>;
  /** Shows the terminal the session runs in; false when it is not known (any more). */
  showTerminal(record: SessionRecord): boolean;
  inform(message: string): void;
  warn(message: string): void;
  failedText(title: string): string;
}

/** Marks the record seen, then shows its terminal or its chat when this window can, or says why it cannot. Never rejects. */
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
    await effects.openChat(record);
  } catch {
    failed();
  }
}
