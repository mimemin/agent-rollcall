// Which open window a session, or a folder, belongs to. Pure; no VS Code API.
//
// Windows register what they have open (`src/state/windowRegistry.ts`); a session says only which folder
// it runs for. The window is the one with a folder that holds the session's folder. With nested windows
// the deepest folder wins: a window opened on a subfolder is the closer one.
import { needsYou } from '../model/order';
import type { SessionRecord } from '../model/sessionRecord';
import type { WindowEntry } from '../state/windowRegistry';
import { comparable, isInside } from './folders';

/**
 * The window with the deepest folder that holds `folder`; windows with folders of one depth keep the order
 * given. Undefined when that window is the one with `selfKey`: what this window holds most deeply is its
 * own, and a window above it is no closer to it.
 */
export function windowOfFolder(
  folder: string, windows: readonly WindowEntry[], selfKey: string | undefined, platform: NodeJS.Platform,
): WindowEntry | undefined {
  if (folder === '') return undefined;
  let best: { window: WindowEntry; depth: number } | undefined;
  for (const window of windows) {
    const own = window.key === selfKey;
    for (const held of window.folders) {
      if (held === '' || !isInside(folder, held, platform)) continue;
      const depth = comparable(held, platform).length;
      // At one depth this window wins: the session is as much its own as the other's.
      if (best === undefined || depth > best.depth || (own && depth === best.depth)) best = { window, depth };
    }
  }
  return best === undefined || best.window.key === selfKey ? undefined : best.window;
}

/**
 * The other window a session is in: by the folder it started in (one that moved into a worktree stays with
 * its window), else by the one it runs in now. Undefined when no registered window holds either.
 */
export function windowOf(
  record: Pick<SessionRecord, 'cwd' | 'originCwd' | 'latestCwd'>, windows: readonly WindowEntry[],
  selfKey: string | undefined, platform: NodeJS.Platform,
): WindowEntry | undefined {
  for (const folder of [record.originCwd ?? record.cwd, record.latestCwd]) {
    if (folder === undefined) continue;
    const window = windowOfFolder(folder, windows, selfKey, platform);
    if (window !== undefined) return window;
  }
  return undefined;
}

/** Per window key, how many of `records` wait for the user; a window with none has no entry. */
export function needsYouByWindow(
  records: readonly SessionRecord[], windows: readonly WindowEntry[], platform: NodeJS.Platform,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (!needsYou(record.state)) continue;
    const window = windowOf(record, windows, undefined, platform);
    if (window !== undefined) counts.set(window.key, (counts.get(window.key) ?? 0) + 1);
  }
  return counts;
}
