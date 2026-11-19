// VS Code's own record of a Copilot session in its Chat view. Read only: nothing here writes.
//
// A Chat view session runs in VS Code's agent host, under an id the host gives it. The id on disk is the Copilot
// runtime's, which VS Code keeps as `sdkSessionId` beside its own in the agent host's database. Only the host's id
// opens the session the user has; the id on disk opens a second copy of it, of another kind
// (docs/design/copilot-internals.md, "Opening a session").
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSION_ID } from '../../sources/copilot/paths';

/** The agent host's database, in VS Code's global storage folder. */
export const AGENT_HOST_DB = 'agent-host.db';
/** The scheme of the link VS Code's own opener shows in the Chat view, or in the chat tab the session has. */
export const HOST_LINK_SCHEME = 'agent-host-session';

const PLAIN_OWNER = /^([a-z][a-z0-9-]*):\/([A-Za-z0-9_-]+)$/;
/** The chats VS Code still has whose runtime data mentions a text. A deleted chat's session is not one to open. */
export const CHATS_OF_SESSION = 'SELECT owner_session_uri AS owner, provider_data AS data FROM chats_v2 WHERE provider_data LIKE ? AND tombstoned = 0';
/** The chats VS Code shows as unread: not read, not archived, not deleted. */
export const UNREAD_CHATS = 'SELECT provider_data AS data FROM chats_v2 WHERE is_read = 0 AND archived = 0 AND tombstoned = 0';
/** The longest the unread sessions are kept without asking the database again. */
export const UNREAD_MAX_AGE_MS = 30_000;

/**
 * The link for a host session `<provider>:/<id>`: `agent-host-session://<provider>/<id>`. Undefined for any other
 * form (a remote host's, one with a query), which this link cannot carry as it is.
 */
export function hostSessionLink(owner: string): string | undefined {
  const match = PLAIN_OWNER.exec(owner);
  return match === null ? undefined : `${HOST_LINK_SCHEME}://${match[1]}/${match[2]}`;
}

/**
 * Where the database may be, from the extension's own storage folder: beside it, and from a profile of its own,
 * in the default profile as well.
 */
export function agentHostDbPaths(storage: string): string[] {
  if (storage === '') return [];
  const globalStorage = dirname(storage);
  const paths = [join(globalStorage, AGENT_HOST_DB)];
  const profiles = dirname(dirname(globalStorage));
  if (basename(profiles) === 'profiles') paths.push(join(dirname(profiles), 'globalStorage', AGENT_HOST_DB));
  return paths;
}

/** As much of a database as the lookup needs. */
export interface HostDatabase {
  rows(sql: string, ...params: string[]): unknown[];
  close(): void;
}

/** Opens the database at `path` for reading, or throws. */
export type OpenDatabase = (path: string) => HostDatabase;

/** The database as a file nobody else changes: read without a lock, and with no file made beside it. */
function immutable(path: string): URL {
  const url = pathToFileURL(path);
  url.searchParams.set('immutable', '1');
  return url;
}

/**
 * Node's own SQLite, read only, so a missing file stays missing. Throws on a Node without it.
 *
 * VS Code keeps the database in write-ahead mode. While a process holds it, its `-wal` and `-shm` files are there
 * and hold the newest rows, so it is opened as it is. While nobody holds it, a plain read would create those two
 * files and leave them; the file alone is then the whole database, and it is read as immutable instead.
 */
export const openWithNodeSqlite: OpenDatabase = (path) => {
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  if (sqlite === undefined) throw new Error('This Node has no SQLite.');
  const held = existsSync(`${path}-wal`) && existsSync(`${path}-shm`);
  const db = new sqlite.DatabaseSync(held ? path : immutable(path), { readOnly: true });
  return { rows: (sql, ...params) => db.prepare(sql).all(...params), close: () => db.close() };
};

/** The id on disk of the session a chat row runs, from its `provider_data`. */
function sdkSessionOf(row: unknown): string | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  const { data } = row as { data?: unknown };
  if (typeof data !== 'string') return undefined;
  try {
    const id = (JSON.parse(data) as { sdkSessionId?: unknown } | null)?.sdkSessionId;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

function ownerOf(row: unknown, sessionId: string): string | undefined {
  const owner = (row as { owner?: unknown } | null)?.owner;
  return typeof owner === 'string' && sdkSessionOf(row) === sessionId ? owner : undefined;
}

function closeQuietly(db: HostDatabase | undefined): void {
  try {
    db?.close();
  } catch {
    // Nothing was written; an unclosed read handle goes with the process.
  }
}

/**
 * The host session whose chat runs the session `sessionId` on disk, as VS Code recorded it; undefined when no
 * database at `paths` says. The database is VS Code's own and may change shape with any release, be busy or be
 * absent: all of that reads as undefined, never as an error.
 */
export function findHostSession(paths: readonly string[], sessionId: string, open: OpenDatabase = openWithNodeSqlite): string | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  for (const path of paths) {
    let db: HostDatabase | undefined;
    try {
      db = open(path);
      for (const row of db.rows(CHATS_OF_SESSION, `%${sessionId}%`)) {
        const owner = ownerOf(row, sessionId);
        if (owner !== undefined) return owner;
      }
    } catch {
      // Not there, not this shape, or busy: the next place, then the caller's fallback.
    } finally {
      closeQuietly(db);
    }
  }
  return undefined;
}

/**
 * The ids on disk of the sessions whose chat VS Code shows as unread, from every database at `paths` that can be
 * read, as the lookup of one session asks them all; none when none can. VS Code marks a chat unread when its
 * answer came while the chat was not on screen, and read when the user opens it.
 */
export function unreadSessions(paths: readonly string[], open: OpenDatabase = openWithNodeSqlite): string[] {
  const ids = new Set<string>();
  for (const path of paths) {
    let db: HostDatabase | undefined;
    try {
      db = open(path);
      for (const id of db.rows(UNREAD_CHATS).map(sdkSessionOf)) if (id !== undefined && SESSION_ID.test(id)) ids.add(id);
    } catch {
      // Not there, not this shape, or busy: the next place.
    } finally {
      closeQuietly(db);
    }
  }
  return [...ids];
}

/** The size and time of each database and of its write-ahead log, where VS Code's writes land first. */
function fileStamps(paths: readonly string[]): string {
  return paths.flatMap((path) => [path, `${path}-wal`]).map((file) => {
    try {
      const info = statSync(file);
      return `${info.size}:${info.mtimeMs}`;
    } catch {
      return '-';
    }
  }).join('|');
}

/**
 * The unread sessions, asked of the database only when its files changed, when the caller needs them fresh, or
 * after `UNREAD_MAX_AGE_MS`: the list is wanted at every pass of the reader, and the database is VS Code's.
 */
export class UnreadRecord {
  private ids: readonly string[] = [];
  private stamp: string | undefined;
  private readAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly paths: readonly string[],
    private readonly open: OpenDatabase = openWithNodeSqlite,
    private readonly stampOf: (paths: readonly string[]) => string = fileStamps,
    private readonly now: () => number = Date.now,
  ) {}

  read(fresh: boolean): readonly string[] {
    const now = this.now();
    const stamp = this.stampOf(this.paths);
    if (fresh || stamp !== this.stamp || now - this.readAt >= UNREAD_MAX_AGE_MS) {
      this.ids = unreadSessions(this.paths, this.open);
      this.stamp = stamp;
      this.readAt = now;
    }
    return this.ids;
  }
}
