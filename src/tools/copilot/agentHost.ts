// VS Code's own record of a Copilot session in its Chat view. Read only: nothing here writes.
//
// A Chat view session runs in VS Code's agent host, under an id the host gives it. The id on disk is the Copilot
// runtime's, which VS Code keeps as `sdkSessionId` beside its own in the agent host's database. Only the host's id
// opens the session the user has; the id on disk opens a second copy of it, of another kind
// (docs/design/copilot-internals.md, "Opening a session").
import { basename, dirname, join } from 'node:path';
import { SESSION_ID } from '../../sources/copilot/paths';

/** The agent host's database, in VS Code's global storage folder. */
export const AGENT_HOST_DB = 'agent-host.db';
/** The scheme of the link VS Code's own opener shows in the Chat view, or in the chat tab the session has. */
export const HOST_LINK_SCHEME = 'agent-host-session';

const PLAIN_OWNER = /^([a-z][a-z0-9-]*):\/([A-Za-z0-9_-]+)$/;
/** The chats whose runtime data mentions a text; the one table and the two columns this build reads. */
export const CHATS_OF_SESSION = 'SELECT owner_session_uri AS owner, provider_data AS data FROM chats_v2 WHERE provider_data LIKE ?';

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

/** Node's own SQLite, read only, so a missing file stays missing. Throws on a Node without it. */
export const openWithNodeSqlite: OpenDatabase = (path) => {
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  if (sqlite === undefined) throw new Error('This Node has no SQLite.');
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  return { rows: (sql, ...params) => db.prepare(sql).all(...params), close: () => db.close() };
};

function ownerOf(row: unknown, sessionId: string): string | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  const { owner, data } = row as { owner?: unknown; data?: unknown };
  if (typeof owner !== 'string' || typeof data !== 'string') return undefined;
  try {
    return (JSON.parse(data) as { sdkSessionId?: unknown } | null)?.sdkSessionId === sessionId ? owner : undefined;
  } catch {
    return undefined;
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
      try {
        db?.close();
      } catch {
        // Nothing was written; an unclosed read handle goes with the process.
      }
    }
  }
  return undefined;
}
