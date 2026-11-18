// Where GitHub Copilot keeps its data, and the names and small files found there. Pure.
import { join } from 'node:path';

/** `client_name` of a session in VS Code's Chat view. */
export const CHAT_CLIENT = 'vscode-agent-host';
/** `client_name` of a session of `copilot` in a terminal. */
export const TERMINAL_CLIENT = 'github/cli';

/** A session folder's name: letters, digits and dashes only, so it is safe in a path. Dotted folders never match. */
export const SESSION_ID = /^[0-9A-Za-z-]{8,128}$/;

const LOCK_NAME = /^inuse\.(\d{1,10})\.lock$/;
/** The largest pid any platform uses; a larger number in a file name is not one. */
const MAX_PID = 0x7fffffff;

/** The setting if set, else `$COPILOT_HOME`, else `.copilot` in the user's home folder. */
export function resolveCopilotHome(setting: string | undefined, env: NodeJS.ProcessEnv, home: string): string {
  const fromSetting = setting?.trim();
  if (fromSetting !== undefined && fromSetting !== '') return fromSetting;
  const fromEnv = env.COPILOT_HOME?.trim();
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  return join(home, '.copilot');
}

/** The pids of the in-use locks among a session folder's file names. Pid 0 names a process group to `process.kill`: never one of these. */
export function lockPids(names: readonly string[]): number[] {
  return names.flatMap((name) => {
    const pid = Number(LOCK_NAME.exec(name)?.[1] ?? 0);
    return pid > 0 && pid <= MAX_PID ? [pid] : [];
  });
}

/** What the card takes from `workspace.yaml`. */
export interface WorkspaceInfo { client?: string; name?: string; cwd?: string; branch?: string }

function scalar(raw: string): string | undefined {
  const value = raw.trim();
  if (value === '' || value === '~' || value === 'null' || /^[|>]/.test(value)) return undefined;
  if (value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      return typeof parsed === 'string' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("'")) return value.endsWith("'") && value.length >= 2 ? value.slice(1, -1).replace(/''/g, "'") : undefined;
  return value;
}

/** Reads the plain top-level `key: value` lines it needs; anything else is left unknown. */
export function parseWorkspace(text: string): WorkspaceInfo {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-z_]+):(?:\s+(.*))?$/.exec(line);
    const value = match === null ? undefined : scalar(match[2] ?? '');
    if (match?.[1] !== undefined && value !== undefined) fields.set(match[1], value);
  }
  return { client: fields.get('client_name'), name: fields.get('name'), cwd: fields.get('cwd'), branch: fields.get('branch') };
}
