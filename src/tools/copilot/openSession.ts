// Whether a Copilot session can be opened from this window, and opening it. Pure; no VS Code import.
//
// A Chat view session is shown where it lives: in its chat tab when it has one, else in the Chat view
// (docs/design/copilot-internals.md, "Opening a session"). A terminal session is shown in its terminal when the
// matcher found that terminal in this window. Nothing here sends a message or starts a process.
import type { SessionRecord } from '../../model/sessionRecord';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../sources/copilot/paths';
import { fill, type Strings } from '../../view/strings';
import { isInAnyFolder } from '../folders';
import type { OpenCheck } from '../tool';

export const COPILOT_EXTENSION_ID = 'GitHub.copilot-chat';
/** The address scheme of a Copilot session in VS Code's chat. */
export const SESSION_SCHEME = 'copilotcli';
/** VS Code's "Move Chat into Side Bar": the chat tab in front goes to the Chat view, and the tab closes. */
export const MOVE_TO_CHAT_VIEW_COMMAND = 'workbench.action.chat.openInSidebar';
/** Brings the Chat view forward and leaves the session it shows as it is. */
export const CHAT_VIEW_FOCUS_COMMAND = 'workbench.panel.chat.view.copilot.focus';
/**
 * The session picker in the Chat view's title. A pick there opens the session the way the Chat view's own list does,
 * which keeps a pending confirmation; no command opens a given session that way.
 */
export const PICK_SESSION_COMMAND = 'workbench.action.chat.pickAgentSession';

export type CopilotOpenCheck =
  | { canOpen: true }
  | { canOpen: false; reason: 'terminalNotMatched' | 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };

/** A session with a turn running or an answer awaited. Moving one loses the confirmation it is waiting on. */
export const isLive = (record: Pick<SessionRecord, 'state'>): boolean => record.state === 'working' || record.state === 'waitingForYou';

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

/** The check as the panel shows it: the reason a sentence in `strings`; `chatViewOnly` when a click just shows the Chat view. */
export function describeCheck(check: CopilotOpenCheck, strings: Strings, toolName: string, chatViewOnly = false): OpenCheck {
  if (check.canOpen) return chatViewOnly ? { canOpen: true, label: fill(strings['action.openSidebar'], toolName) } : check;
  const reason = check.reason === 'extensionMissing' ? fill(strings['open.extensionMissing'], toolName) : strings[`open.${check.reason}`];
  return { canOpen: false, reason };
}

/** What showing a Chat view session needs of the window. `Tab` is compared by identity. */
export interface ChatPlaces<Tab> {
  /** The chat tabs open in this window. */
  chatTabs(): readonly Tab[];
  /** The tab in front, when it is a chat tab. */
  activeChatTab(): Tab | undefined;
  /** Whether a chat tab carries this title: all an extension can learn of what a chat tab holds. */
  hasChatTabTitled(title: string): boolean;
  showChatView(): Thenable<unknown>;
  /** Opens the Chat view's session picker. */
  pickSession(): Thenable<unknown>;
  /** Opens the session as a tab, or brings the tab it has to the front. */
  openTab(sessionId: string): Thenable<unknown>;
  moveToChatView(): Thenable<unknown>;
  closeTab(tab: Tab): Thenable<unknown>;
}

/**
 * Shows a session where the user has it. VS Code can address a session only as a tab, and it reuses the tab a
 * session has: a tab that was there before is the place, and a new one means the session lives in the Chat view, so
 * it goes there. A tab left over after that is a second view of a session the Chat view already showed. When the
 * move fails the tab stays, since it shows the right session. Rejects only when the session could not be opened.
 *
 * A live session is not reopened or moved: its pending confirmation would not come back. It gets its own tab when
 * one carries its title, else the Chat view comes forward with its session picker open, for the user to pick it.
 */
export async function openChatSession<Tab>(
  record: Pick<SessionRecord, 'sessionId' | 'state' | 'title'>,
  places: ChatPlaces<Tab>,
): Promise<void> {
  const { sessionId } = record;
  if (isLive(record)) {
    if (record.title !== undefined && places.hasChatTabTitled(record.title)) await places.openTab(sessionId);
    else await showWithPicker(places);
    return;
  }
  const before = new Set(places.chatTabs());
  await places.openTab(sessionId);
  const tab = places.activeChatTab();
  if (tab === undefined || before.has(tab)) return;
  try {
    await places.moveToChatView();
    if (places.chatTabs().includes(tab)) await places.closeTab(tab);
  } catch {
    // The session is on screen either way.
  }
}

async function showWithPicker(places: Pick<ChatPlaces<unknown>, 'showChatView' | 'pickSession'>): Promise<void> {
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
