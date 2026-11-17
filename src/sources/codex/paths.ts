// Where Codex keeps its data, and what a thread id says about where its session file is. Pure.
import { join } from 'node:path';

/** The setting if set, else `$CODEX_HOME`, else `.codex` in the user's home folder. */
export function resolveCodexHome(setting: string | undefined, env: NodeJS.ProcessEnv, home: string): string {
  const fromSetting = setting?.trim();
  if (fromSetting !== undefined && fromSetting !== '') return fromSetting;
  const fromEnv = env.CODEX_HOME?.trim();
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  return join(home, '.codex');
}

/** A thread id as Codex writes it (a UUID): letters, digits and dashes only, so it is safe in a path. */
export const THREAD_ID = /^[0-9A-Za-z-]{8,128}$/;

/**
 * When the thread was created, from its id: Codex's thread ids are UUID version 7, whose first 48 bits
 * are epoch milliseconds. Undefined for an id of another shape.
 */
export function threadTime(threadId: string): number | undefined {
  const hex = threadId.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex) || hex[12] !== '7') return undefined;
  const at = Number.parseInt(hex.slice(0, 12), 16);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

/** `sessions/YYYY/MM/DD` for the local date of `at`. */
export function dayFolder(home: string, at: number): string {
  const d = new Date(at);
  const two = (n: number): string => String(n).padStart(2, '0');
  return join(home, 'sessions', String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()));
}
