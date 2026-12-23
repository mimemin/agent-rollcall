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

/** The folder a session started in (one that moved into a worktree stays with its window) and the one it runs in now. */
const foldersOf = (record: SessionRecord): string[] =>
  [record.originCwd ?? record.cwd, record.latestCwd].filter((path): path is string => path !== undefined && path !== '');

/**
 * Splits `records` into this window's and the others, both in the order given. A record is this window's when the
 * window has no folder, when it is a closed card (remembered per window), when the window can open it (`openable`:
 * one in a terminal of this window, for one), when its folder is not known, or when one of its folders is inside the
 * window's.
 *
 * `kept` carries, from one call to the next, the ids seen inside the window's folders: such a session stays, since
 * what a reader knows about its folder can lag behind a move (into a worktree, its start folder is read from the
 * transcript after the new folder is already registered). The caller empties it when the window's folders change.
 */
export function splitByWindow<R extends SessionRecord>(
  records: readonly R[], folders: string[], openable: (record: R) => boolean, platform: NodeJS.Platform,
  kept: Set<string> = new Set(),
): { mine: R[]; others: R[] } {
  const mine: R[] = [];
  const others: R[] = [];
  for (const record of records) {
    const own = foldersOf(record);
    const inside = own.some((path) => isInAnyFolder(path, folders, platform));
    if (inside) kept.add(record.id);
    const here = inside || folders.length === 0 || record.state === 'closed' || own.length === 0
      || kept.has(record.id) || openable(record);
    (here ? mine : others).push(record);
  }
  return { mine, others };
}
