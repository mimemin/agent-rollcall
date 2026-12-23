// Which sessions a window lists as its own. Pure; no VS Code API.
//
// No tool records which window a session is in, so the folder it runs for decides: it is this
// window's when that folder is inside one of the window's. Two windows on the same or nested folders
// both list it. A rule that is wrong costs one click, since the panel can list the others too.
import type { SessionRecord } from '../model/sessionRecord';
import { isInAnyFolder } from './folders';

/** The `sessionsFrom` setting. */
export type SessionsFrom = 'thisWindow' | 'allWindows';

/** 'allWindows' only when the setting says exactly that. */
export function readSessionsFrom(value: unknown): SessionsFrom {
  return value === 'allWindows' ? 'allWindows' : 'thisWindow';
}

/** True in a window with no folder, for a closed card (remembered per window), an unknown folder, or a folder inside the window's. */
function inFolders(record: SessionRecord, folders: string[], platform: NodeJS.Platform): boolean {
  if (folders.length === 0 || record.state === 'closed') return true;
  // The folder it started in (a session that moved into a worktree stays with its window) and the one it runs in now.
  const own = [record.originCwd ?? record.cwd, record.latestCwd].filter((path) => path !== undefined && path !== '');
  return own.length === 0 || own.some((path) => isInAnyFolder(path, folders, platform));
}

/**
 * Splits `records` into this window's and the others, both in the order given. A session the window can
 * open (`openable`) is its own wherever it runs: one in a terminal of this window, for one.
 */
export function splitByWindow<R extends SessionRecord>(
  records: readonly R[], folders: string[], openable: (record: R) => boolean, platform: NodeJS.Platform,
): { mine: R[]; others: R[] } {
  const mine: R[] = [];
  const others: R[] = [];
  for (const record of records) (inFolders(record, folders, platform) || openable(record) ? mine : others).push(record);
  return { mine, others };
}
