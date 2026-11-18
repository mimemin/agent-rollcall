// Reads Claude Code's per-process registry, `<claudeHome>/sessions/<pid>.json`.
// Undocumented format (see docs/design/claude-code-internals.md): a missing or wrong-typed
// field is left unknown, and a malformed file is skipped. Nothing here throws.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RegistryEntry {
  pid: number; sessionId: string; cwd?: string; name?: string;
  status?: 'busy' | 'idle' | 'waiting'; waitingFor?: string;
  startedAt?: number; statusUpdatedAt?: number; kind?: string; entrypoint?: string;
  /** The Claude Code version that wrote the entry. */
  version?: string;
  /** A status was there but was none of the known words: the registry's shape has moved. */
  statusUnknown?: true;
}

const STATUSES: ReadonlySet<string> = new Set(['busy', 'idle', 'waiting']);

/** A session id used in a file path: Claude Code writes UUIDs, so anything with a separator or a dot is refused. */
export const PATH_SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Only `<pid>.json`; the sibling `<pid>.<hash>.key` files are secrets and never match. */
const REGISTRY_FILE = /^\d+\.json$/;

type Json = Record<string, unknown>;

const str = (o: Json, key: string): string | undefined => {
  const v = o[key];
  return typeof v === 'string' ? v : undefined;
};
const num = (o: Json, key: string): number | undefined => {
  const v = o[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

/** One registry file's content, or undefined unless it carries a numeric pid and a plain session id (`PATH_SAFE_ID`). */
export function parseRegistryEntry(json: string): RegistryEntry | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Json;

  const pid = o.pid;
  const sessionId = o.sessionId;
  // A pid of 0 or below names a process group (or every process) to process.kill: never pass one on.
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (typeof sessionId !== 'string' || !PATH_SAFE_ID.test(sessionId)) return undefined;

  const status = str(o, 'status');
  const statusUnknown = o.status !== undefined && (status === undefined || !STATUSES.has(status));
  const entry: RegistryEntry = {
    pid, sessionId,
    cwd: str(o, 'cwd'), name: str(o, 'name'),
    status: status !== undefined && STATUSES.has(status) ? (status as RegistryEntry['status']) : undefined,
    waitingFor: str(o, 'waitingFor'),
    startedAt: num(o, 'startedAt'), statusUpdatedAt: num(o, 'statusUpdatedAt'),
    kind: str(o, 'kind'), entrypoint: str(o, 'entrypoint'),
    version: str(o, 'version'), statusUnknown: statusUnknown ? true : undefined,
  };
  for (const key of Object.keys(entry) as (keyof RegistryEntry)[]) {
    if (entry[key] === undefined) delete entry[key];
  }
  return entry;
}

/**
 * Whether a process with this pid runs. Signal 0 only checks; EPERM means it exists but
 * belongs to someone else. A pid the OS has reused for another program also counts as alive:
 * telling the two apart needs the process start time, which only a spawned shell could give.
 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The interactive sessions whose process is alive, sorted by pid. Files of exited processes
 * linger in the folder, hence the pid check. A missing or unreadable folder gives [].
 */
export async function readRegistry(home: string, isAlive: (pid: number) => boolean = isPidAlive): Promise<RegistryEntry[]> {
  const dir = join(home, 'sessions');
  let names: string[];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    names = entries.filter((e) => e.isFile() && REGISTRY_FILE.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }

  const parsed = await Promise.all(names.map(async (name) => {
    try {
      return parseRegistryEntry(await readFile(join(dir, name), 'utf8'));
    } catch {
      return undefined; // removed or locked between readdir and read
    }
  }));

  return parsed
    .filter((e): e is RegistryEntry => e?.kind === 'interactive' && isAlive(e.pid))
    .sort((a, b) => a.pid - b.pid);
}
