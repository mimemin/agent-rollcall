// Whether a session can be opened from this window, and opening it. Pure; no VS Code import, so
// the effects (running a command, opening a URI) are passed in.
//
// Opening a session that is live in another process can make the official extension offer to open
// it a second time (docs/design/claude-code-internals.md, "When the jump must not be attempted").
// So the jump is only ever attempted for a record that passes `checkCanOpen`.
import { posix, win32 } from 'node:path';
import { clampStart, stripControl } from '../../model/format';
import type { SessionRecord } from '../../model/sessionRecord';
import { fill, type Strings } from '../../view/strings';

export const OFFICIAL_EXTENSION_ID = 'anthropic.claude-code';
/** The official extension's "open in a tab" command; for a session it already shows, it focuses that tab. */
export const OPEN_COMMAND = 'claude-vscode.editor.open';
/**
 * The command's sixth argument. With it the official extension opens a session it does not show yet
 * where the user keeps Claude Code (`claudeCode.preferredLocation`: the side bar, or an editor tab)
 * and leaves that setting alone. Without it (seen in 2.1.322) such a session always gets a new editor
 * tab, and the setting is rewritten to "panel".
 */
export const OPEN_OPTIONS = { programmatic: 'honor-preferred-location' } as const;
/** The registry entrypoint of a session started by the official extension. */
const VS_CODE_ENTRYPOINT = 'claude-vscode';

export type ClaudeOpenCheck =
  | { canOpen: true }
  | { canOpen: false; reason: 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };

/** A session id as the registry writes it (a UUID): letters, digits and dashes only. */
const PLAIN_SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;

/** `path` normalised for comparison: forward slashes, no dot segments, no trailing slash, lower case on win32. */
function comparable(path: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32';
  const normal = (windows ? win32.normalize(path) : posix.normalize(path)).replace(/\\/g, '/').replace(/\/+$/, '');
  return windows ? normal.toLowerCase() : normal;
}

/** True when `path` is `folder` or lies inside it, comparing whole segments. */
function isInside(path: string, folder: string, platform: NodeJS.Platform): boolean {
  const p = comparable(path, platform);
  const f = comparable(folder, platform);
  return p === f || p.startsWith(`${f}/`);
}

/**
 * Whether the official extension in this window can open `record`: only a session it started
 * (entrypoint `claude-vscode`), only while it is installed, and only when the session's folder is a
 * workspace folder of this window or inside one. The session's folder is the one it was started in:
 * a session that has moved into a git worktree keeps running in the window that started it, and its
 * working folder is then usually outside that window's folders. Path comparison ignores case on
 * win32. A closed session (remembered by this window from an earlier run) needs no folder check.
 */
export function checkCanOpen(
  record: Pick<SessionRecord, 'entrypoint' | 'cwd' | 'originCwd'> & { state?: SessionRecord['state'] },
  workspaceFolders: string[],
  officialInstalled: boolean,
  platform: NodeJS.Platform,
): ClaudeOpenCheck {
  if (record.entrypoint !== VS_CODE_ENTRYPOINT) return { canOpen: false, reason: 'notVsCodeSession' };
  if (!officialInstalled) return { canOpen: false, reason: 'extensionMissing' };
  // A closed session is listed only because this window ran it; its folder is known only once its transcript is read.
  if (record.state === 'closed') return { canOpen: true };
  const started = record.originCwd ?? record.cwd;
  if (started === undefined || started === '' || !workspaceFolders.some((folder) => folder !== '' && isInside(started, folder, platform))) {
    return { canOpen: false, reason: 'otherWindow' };
  }
  return { canOpen: true };
}

/** The official extension's documented URI for a session. */
export function sessionUri(sessionId: string, scheme = 'vscode'): string {
  return `${scheme}://${OFFICIAL_EXTENSION_ID}/open?session=${encodeURIComponent(sessionId)}`;
}

/** The records `checkCanOpen` lets this window open: the only ones a session tab may be matched to. */
export function openableRecords<T extends Pick<SessionRecord, 'entrypoint' | 'cwd' | 'originCwd'>>(
  records: T[],
  workspaceFolders: string[],
  officialInstalled: boolean,
  platform: NodeJS.Platform,
): T[] {
  return records.filter((record) => checkCanOpen(record, workspaceFolders, officialInstalled, platform).canOpen);
}

/**
 * Opens a session that passed `checkCanOpen`: through `OPEN_COMMAND` with the session id and
 * `OPEN_OPTIONS` (no prompt), and through the URI only when that command is missing or fails. Never both.
 * A session id that is not a plain id is refused without doing anything. Resolves true when the
 * command ran or the URI was handled, false otherwise; never rejects.
 */
export async function openSession(
  sessionId: string,
  exec: (command: string, ...args: unknown[]) => Thenable<unknown>,
  openUri: (uri: string) => Thenable<boolean>,
  scheme = 'vscode',
): Promise<boolean> {
  if (!PLAIN_SESSION_ID.test(sessionId)) return false;
  try {
    // (sessionId, prompt, viewColumn, group, fullEditor, options)
    await exec(OPEN_COMMAND, sessionId, undefined, undefined, undefined, undefined, OPEN_OPTIONS);
    return true;
  } catch {
    // Not registered, or it failed: the URI is the fallback.
  }
  try {
    return (await openUri(sessionUri(sessionId, scheme))) === true;
  } catch {
    return false;
  }
}

/** Longest session title a notification names. */
const MAX_NOTICE_TITLE = 120;

/**
 * A session title for a notification: one line, no control characters, bounded. VS Code turns
 * `[text](target)` in a notification into a link, so the pattern is broken apart.
 */
function noticeTitle(record: Pick<SessionRecord, 'title' | 'sessionId'>): string {
  const clean = stripControl(record.title ?? '').replace(/\s+/g, ' ').trim().replace(/\]\(/g, '] (');
  return clampStart(clean === '' ? record.sessionId.slice(0, 8) : clean, MAX_NOTICE_TITLE);
}

/**
 * Where the official extension opens a session it does not show yet, and how that is settled with
 * the user. Its `claudeCode.preferredLocation` setting follows the last place the user opened Claude
 * Code in, so it can say "editor tab" in a window whose sessions all live in the side bar.
 */
export interface LocationEffects {
  /** The official extension's `claudeCode.preferredLocation`. */
  preferred(): 'sidebar' | 'panel';
  /** Whether this window has a Claude Code session tab in its editor area. */
  hasSessionTab(): boolean;
  /** Whether the user answered "tab" before. */
  tabChosen(): boolean;
  /** Asks where to open; resolves the choice, or undefined when the question was closed. */
  ask(message: string, sidebar: string, tab: string): Thenable<'sidebar' | 'tab' | undefined>;
  /** Sets the official extension's preferred location to the side bar. Only ever called on the user's choice. */
  preferSidebar(): Thenable<void>;
  rememberTab(): void;
}

/** What `openRecord` does to the world, passed in so the composition is testable. */
export interface OpenRecordEffects {
  location: LocationEffects;
  markSeen(id: string): void;
  check(record: SessionRecord): ClaudeOpenCheck;
  exec(command: string, ...args: unknown[]): Thenable<unknown>;
  openUri(uri: string): Thenable<boolean>;
  scheme: string;
  strings: Strings;
  /** Why the session cannot be opened from this window. */
  inform(message: string): void;
  /** That the jump was tried and failed. */
  warn(message: string): void;
}

/**
 * Before a closed session opens: when it would get an editor tab in a window that has no session tab,
 * the user is asked once where it should open. False when the question was closed: nothing opens.
 * A question that cannot be asked never blocks the jump.
 */
async function settleLocation(fx: OpenRecordEffects): Promise<boolean> {
  const where = fx.location;
  try {
    if (where.preferred() === 'sidebar' || where.hasSessionTab() || where.tabChosen()) return true;
    const choice = await where.ask(fx.strings['open.askLocation'], fx.strings['open.inSidebar'], fx.strings['open.inTab']);
    if (choice === 'sidebar') await where.preferSidebar();
    else if (choice === 'tab') where.rememberTab();
    return choice !== undefined;
  } catch {
    return true;
  }
}

/**
 * Marks the session seen, then opens it when this window can, or says why it cannot; a jump that
 * fails is reported once, naming the session. Starts no process itself (opening a closed session
 * makes the official extension start it) and never rejects.
 */
export async function openRecord(record: SessionRecord, fx: OpenRecordEffects): Promise<void> {
  fx.markSeen(record.id);
  const check = fx.check(record);
  if (!check.canOpen) {
    fx.inform(fx.strings[`open.${check.reason}`]);
    return;
  }
  // A session that runs is shown where it is. A closed one opens by the preferred location.
  if (record.state === 'closed' && !(await settleLocation(fx))) return;
  if (!(await openSession(record.sessionId, fx.exec, fx.openUri, fx.scheme))) {
    fx.warn(fill(fx.strings['open.failed'], noticeTitle(record)));
  }
}
