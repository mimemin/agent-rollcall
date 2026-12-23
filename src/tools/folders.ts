// Comparing a session's folder with a window's workspace folders. Pure; no VS Code API.
import { posix, win32 } from 'node:path';

/** `path` normalised for comparison: forward slashes, no dot segments, no trailing slash, lower case on win32. */
export function comparable(path: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32';
  const normal = (windows ? win32.normalize(path) : posix.normalize(path)).replace(/\\/g, '/').replace(/\/+$/, '');
  return windows ? normal.toLowerCase() : normal;
}

/** True when `path` is `folder` or lies inside it, comparing whole segments. */
export function isInside(path: string, folder: string, platform: NodeJS.Platform): boolean {
  const p = comparable(path, platform);
  const f = comparable(folder, platform);
  return p === f || p.startsWith(`${f}/`);
}

/** True when `path` is one of `folders` or lies inside one. Empty paths match nothing. */
export function isInAnyFolder(path: string | undefined, folders: string[], platform: NodeJS.Platform): boolean {
  return path !== undefined && path !== '' && folders.some((folder) => folder !== '' && isInside(path, folder, platform));
}

/** True when `a` and `b` name the same folder, compared as `isInside` does. */
export function isSamePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  return isInside(a, b, platform) && isInside(b, a, platform);
}
