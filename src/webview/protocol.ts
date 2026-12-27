// The messages between the extension host and the Sessions webview. Pure; no VS Code or DOM access.
import type { SessionRecord } from '../model/sessionRecord';
import type { Strings } from '../view/strings';

export type ViewMode = 'auto' | 'cards' | 'rows';

export const VIEW_MODES: readonly ViewMode[] = ['auto', 'cards', 'rows'];

export interface ViewRecord extends SessionRecord {
  canOpen: boolean;
  cannotOpenReason?: string;
  /** What the open action says when it is not the usual "Go to session". */
  openLabel?: string;
  /** This window has the session open now. Left out when it has not, and when that is not known. */
  here?: true;
}

/** The sessions of one folder of another window, under one heading. */
export interface WindowGroup {
  /** The folder's path as compared: two folders of one name stay apart. */
  key: string;
  /** The folder's name. */
  folder: string;
  /** Its repository's name, when known and not the folder's own. */
  repo?: string;
  /** The ids of the records of this group. */
  ids: string[];
  /** A window that is open has this folder: the heading can go there. Left out otherwise. */
  reachable?: true;
}

export interface ViewModel {
  /** In the order to draw them: the host has sorted them already. */
  records: ViewRecord[];
  viewMode: ViewMode;
  /** The host's clock when the model was built, epoch ms. */
  now: number;
  locale: string;
  strings: Strings;
  previewDelayMs: number;
  /** False when no enabled tool's data folder exists: the empty view says so instead of "no sessions". */
  homeFound: boolean;
  /** The names of the enabled tools, in their order: the tools whose data was looked for. Empty when every tool is off. */
  lookedFor: string[];
  /** False until the sessions have been read once: the view shows a quiet loading line, never a guessed empty state. */
  loaded: boolean;
  /** Sentences shown above the cards, in the user's language: a tool whose files held a shape this build does not know. */
  notices: string[];
  /**
   * The sessions of other windows: how many, how many of them need the user, and whether `records` lists
   * them too. Left out when there are none.
   */
  others?: { count: number; needsYou: number; shown: boolean; groups?: WindowGroup[] };
}

export type HostMessage = { type: 'model'; model: ViewModel };

export type WebviewMessage =
  | { type: 'ready' } | { type: 'open'; id: string } | { type: 'markSeen'; id: string }
  | { type: 'copyName'; id: string } | { type: 'reorder'; ids: string[] }
  /** Forget a closed session (its card is removed for good), or set a seen, unanswered question aside (the session goes idle). */
  | { type: 'dismiss'; id: string }
  /** List the sessions of other windows too, or this window's only again. */
  | { type: 'showOthers'; value: boolean }
  /** Go to the window that has the folder of the group `key` open. */
  | { type: 'switchWindow'; key: string };

/** Longest record id accepted from the webview; real ones are `<source>:` plus the tool's session id. */
const MAX_ID = 300;
const MAX_IDS = 10_000;
/** Longest group key accepted from the webview: a folder's path as compared. */
const MAX_KEY = 4_096;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID;

export const isViewMode = (value: unknown): value is ViewMode =>
  typeof value === 'string' && (VIEW_MODES as readonly string[]).includes(value);

/** The message the webview sent, with only its known fields, or undefined for anything else. */
export function parseWebviewMessage(raw: unknown): WebviewMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
      return { type: 'ready' };
    case 'open':
    case 'markSeen':
    case 'copyName':
    case 'dismiss':
      return isId(m.id) ? { type: m.type, id: m.id } : undefined;
    case 'showOthers':
      return typeof m.value === 'boolean' ? { type: 'showOthers', value: m.value } : undefined;
    case 'switchWindow':
      return typeof m.key === 'string' && m.key.length > 0 && m.key.length <= MAX_KEY
        ? { type: 'switchWindow', key: m.key }
        : undefined;
    case 'reorder':
      return Array.isArray(m.ids) && m.ids.length <= MAX_IDS && m.ids.every(isId)
        ? { type: 'reorder', ids: [...m.ids] }
        : undefined;
    default:
      return undefined;
  }
}
