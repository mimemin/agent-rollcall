// The sessions of other windows, one group per folder. Pure; no VS Code API.
import { posix, win32 } from 'node:path';
import type { SessionRecord } from '../model/sessionRecord';
import type { WindowGroup } from '../webview/protocol';
import { comparable } from './folders';

const heading = (group: WindowGroup): string => (group.repo === undefined ? group.folder : `${group.repo} / ${group.folder}`);

/**
 * `records` grouped by the folder each runs in (else started in), the groups in the order of their
 * headings. `repoOf` gives the name of a folder's repository where it is known; a repository named like
 * its folder is left out. A record with no folder is in no group.
 */
export function groupByFolder(
  records: readonly SessionRecord[], platform: NodeJS.Platform, repoOf: (folder: string) => string | undefined,
): WindowGroup[] {
  const path = platform === 'win32' ? win32 : posix;
  const groups = new Map<string, WindowGroup>();
  for (const record of records) {
    const folder = record.latestCwd || record.originCwd || record.cwd;
    if (!folder) continue;
    const key = comparable(folder, platform);
    let group = groups.get(key);
    if (group === undefined) {
      const name = path.basename(folder) || folder;
      const repo = repoOf(folder);
      group = { key, folder: name, ids: [] };
      if (repo !== undefined && repo.toLowerCase() !== name.toLowerCase()) group.repo = repo;
      groups.set(key, group);
    }
    group.ids.push(record.id);
  }
  return [...groups.values()].sort((a, b) => heading(a).localeCompare(heading(b)));
}
