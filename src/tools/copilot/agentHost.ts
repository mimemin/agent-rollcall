// VS Code's own record of a Copilot session in its Chat view. Read only: nothing here writes.
//
// A Chat view session runs in VS Code's agent host, under an id the host gives it. The id on disk is the Copilot
// runtime's, which VS Code keeps as `sdkSessionId` beside its own in the agent host's database. Only the host's id
// opens the session the user has; the id on disk opens a second copy of it, of another kind
// (docs/design/copilot-internals.md, "Opening a session").
import { basename, dirname, join } from 'node:path';
import { clampStart, stripControl } from '../../model/format';
import { SESSION_ID } from '../../sources/copilot/paths';
import { closeQuietly, fileStamps, openWithNodeSqlite, type HostDatabase, type OpenDatabase } from '../vscodeDb';

export { openWithNodeSqlite, type HostDatabase, type OpenDatabase } from '../vscodeDb';

/** The agent host's database, in VS Code's global storage folder. */
export const AGENT_HOST_DB = 'agent-host.db';
/** The scheme of the link VS Code's own opener shows in the Chat view, or in the chat tab the session has. */
export const HOST_LINK_SCHEME = 'agent-host-session';

const PLAIN_OWNER = /^([a-z][a-z0-9-]*):\/([A-Za-z0-9_-]+)$/;
/** The chats VS Code still has whose runtime data mentions a text. A deleted chat's session is not one to open. */
export const CHATS_OF_SESSION = 'SELECT owner_session_uri AS owner, provider_data AS data FROM chats_v2 WHERE provider_data LIKE ? AND tombstoned = 0';
/** The chats of one host session that VS Code still has. */
export const CHATS_OF_OWNER = 'SELECT provider_data AS data FROM chats_v2 WHERE owner_session_uri = ? AND tombstoned = 0';
/** The chats VS Code shows as unread: not read, not archived, not deleted. */
export const UNREAD_CHATS = 'SELECT provider_data AS data FROM chats_v2 WHERE is_read = 0 AND archived = 0 AND tombstoned = 0';
/**
 * Each session's own chat with the record of its host session, which holds the title VS Code shows for it
 * (`payload.data.summary`). A chat started from another chat's tool call has a parent and no session of its own.
 */
export const SESSION_TITLES = 'SELECT c.provider_data AS data, s.payload AS payload FROM chats_v2 c JOIN sessions_v2 s ON s.session_uri = c.owner_session_uri WHERE c.tombstoned = 0 AND c.parent_chat IS NULL';
/** The longest the unread sessions and the titles are kept without asking the database again. */
export const UNREAD_MAX_AGE_MS = 30_000;
/** The longest title kept, as for a title from the session's own files. */
const MAX_TITLE = 120;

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
 * The id on disk of the session that the host session `owner` (`<provider>:/<hostId>`) runs, the other way round
 * from `findHostSession`; undefined when no database at `paths` says.
 */
export function findSdkSession(paths: readonly string[], owner: string, open: OpenDatabase = openWithNodeSqlite): string | undefined {
  for (const path of paths) {
    let db: HostDatabase | undefined;
    try {
      db = open(path);
      for (const row of db.rows(CHATS_OF_OWNER, owner)) {
        const id = sdkSessionOf(row);
        if (id !== undefined && SESSION_ID.test(id)) return id;
      }
    } catch {
      // Not there, not this shape, or busy: the next place.
    } finally {
      closeQuietly(db);
    }
  }
  return undefined;
}

/** The title in a session record's payload, on one line and without control characters; undefined when blank or of another shape. */
function titleOf(row: unknown): string | undefined {
  const payload = (row as { payload?: unknown } | null)?.payload;
  if (typeof payload !== 'string') return undefined;
  try {
    const summary = (JSON.parse(payload) as { data?: { summary?: unknown } } | null)?.data?.summary;
    if (typeof summary !== 'string') return undefined;
    const title = stripControl(summary).replace(/\s+/g, ' ').trim();
    return title === '' ? undefined : clampStart(title, MAX_TITLE);
  } catch {
    return undefined;
  }
}

/**
 * The ids on disk of the sessions whose chat VS Code shows as unread, from every database at `paths` that can be
 * read, as the lookup of one session asks them all; none when none can. VS Code marks a chat unread when its
 * answer came while the chat was not on screen, and read when the user opens it.
 */
export function unreadSessions(paths: readonly string[], open: OpenDatabase = openWithNodeSqlite): string[] {
  return [...readHostRecord(paths, open).unread];
}

/**
 * The title VS Code shows for each session on disk, by its id, from the first database at `paths` that names it.
 * VS Code makes the title from the conversation (`titleSource` "auto") or takes the one the user gave; the
 * session's own files have only the first message. None when no database can be read.
 */
export function sessionTitles(paths: readonly string[], open: OpenDatabase = openWithNodeSqlite): Map<string, string> {
  return readHostRecord(paths, open).titles;
}

/** Both reads, each database opened once. A query that fails (an older VS Code has no sessions table) leaves the other's answer. */
function readHostRecord(paths: readonly string[], open: OpenDatabase): { unread: Set<string>; titles: Map<string, string> } {
  const unread = new Set<string>();
  const titles = new Map<string, string>();
  for (const path of paths) {
    let db: HostDatabase | undefined;
    try {
      db = open(path);
    } catch {
      continue; // Not there or busy: the next place.
    }
    try {
      for (const id of db.rows(UNREAD_CHATS).map(sdkSessionOf)) if (id !== undefined && SESSION_ID.test(id)) unread.add(id);
    } catch {
      // Not this shape: no unread sessions from here.
    }
    try {
      for (const row of db.rows(SESSION_TITLES)) {
        const id = sdkSessionOf(row);
        const title = titleOf(row);
        if (id !== undefined && title !== undefined && SESSION_ID.test(id) && !titles.has(id)) titles.set(id, title);
      }
    } catch {
      // Not this shape: no titles from here.
    }
    closeQuietly(db);
  }
  return { unread, titles };
}

/**
 * What the reader takes from VS Code's record at every pass: the unread sessions and the titles. Asked of the
 * database only when its files changed, when the caller needs it fresh, or after `UNREAD_MAX_AGE_MS`, since the
 * database is VS Code's.
 */
export class HostRecord {
  private ids: readonly string[] = [];
  private names: ReadonlyMap<string, string> = new Map();
  private stamp: string | undefined;
  private readAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly paths: readonly string[],
    private readonly open: OpenDatabase = openWithNodeSqlite,
    private readonly stampOf: (paths: readonly string[]) => string = fileStamps,
    private readonly now: () => number = Date.now,
  ) {}

  /** The sessions VS Code shows as unread; `fresh` asks the database whatever the stamp says. */
  unread(fresh: boolean): readonly string[] {
    this.refresh(fresh);
    return this.ids;
  }

  /** The title VS Code shows for each session on disk. */
  titles(): ReadonlyMap<string, string> {
    this.refresh(false);
    return this.names;
  }

  private refresh(fresh: boolean): void {
    const now = this.now();
    const stamp = this.stampOf(this.paths);
    if (fresh || stamp !== this.stamp || now - this.readAt >= UNREAD_MAX_AGE_MS) {
      const read = readHostRecord(this.paths, this.open);
      this.ids = [...read.unread];
      this.names = read.titles;
      this.stamp = stamp;
      this.readAt = now;
    }
  }
}
