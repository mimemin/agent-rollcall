// Whether a session can be opened from this window, and opening it. Pure; no VS Code import, so
// the effects (running a command, opening a URI) are passed in.
//
// Opening a session that is live in another process can make the official extension offer to open
// it a second time (docs/design/claude-code-internals.md, "When the jump must not be attempted").
// So the jump is only ever attempted for a record that passes `checkCanOpen`.
import { posix, win32 } from 'node:path';
import type { SessionRecord } from '../model/sessionRecord';

export const OFFICIAL_EXTENSION_ID = 'anthropic.claude-code';
/** The official extension's "open in a tab" command; for a session it already shows, it focuses that tab. */
export const OPEN_COMMAND = 'claude-vscode.editor.open';
/** The registry entrypoint of a session started by the official extension. */
const VS_CODE_ENTRYPOINT = 'claude-vscode';

export type OpenCheck =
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
 * workspace folder of this window or inside one. Path comparison ignores case on win32.
 */
export function checkCanOpen(
  record: Pick<SessionRecord, 'entrypoint' | 'cwd'>,
  workspaceFolders: string[],
  officialInstalled: boolean,
  platform: NodeJS.Platform,
): OpenCheck {
  if (record.entrypoint !== VS_CODE_ENTRYPOINT) return { canOpen: false, reason: 'notVsCodeSession' };
  if (!officialInstalled) return { canOpen: false, reason: 'extensionMissing' };
  const cwd = record.cwd;
  if (cwd === undefined || cwd === '' || !workspaceFolders.some((folder) => folder !== '' && isInside(cwd, folder, platform))) {
    return { canOpen: false, reason: 'otherWindow' };
  }
  return { canOpen: true };
}

/** The official extension's documented URI for a session. */
export function sessionUri(sessionId: string, scheme = 'vscode'): string {
  return `${scheme}://${OFFICIAL_EXTENSION_ID}/open?session=${encodeURIComponent(sessionId)}`;
}

/**
 * Opens a session that passed `checkCanOpen`: through `OPEN_COMMAND` with the session id only (no
 * prompt, no options), and through the URI only when that command is missing or fails. Never both.
 * A session id that is not a plain id is refused without doing anything.
 */
export async function openSession(
  sessionId: string,
  exec: (command: string, ...args: unknown[]) => Thenable<unknown>,
  openUri: (uri: string) => Thenable<boolean>,
  scheme = 'vscode',
): Promise<void> {
  if (!PLAIN_SESSION_ID.test(sessionId)) return;
  try {
    await exec(OPEN_COMMAND, sessionId);
    return;
  } catch {
    // Not registered, or it failed: the URI is the fallback.
  }
  await openUri(sessionUri(sessionId, scheme));
}
