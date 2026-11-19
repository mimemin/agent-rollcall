// Reading one of VS Code's own SQLite databases. Read only: nothing here writes, and no file is made beside one.
//
// The databases are VS Code's, undocumented, and may change shape with any release, be busy or be absent. Every
// caller treats a failure as "not known".
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** As much of a database as a lookup needs. */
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
 * A database in write-ahead mode has its `-wal` and `-shm` files while a process holds it, and the newest rows are
 * in them, so it is opened as it is. Without them a plain read would create those two files and leave them, or take
 * a lock on a database kept in another mode; the file alone is then the whole database, and it is read as immutable.
 */
export const openWithNodeSqlite: OpenDatabase = (path) => {
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  if (sqlite === undefined) throw new Error('This Node has no SQLite.');
  const held = existsSync(`${path}-wal`) && existsSync(`${path}-shm`);
  const db = new sqlite.DatabaseSync(held ? path : immutable(path), { readOnly: true });
  return { rows: (sql, ...params) => db.prepare(sql).all(...params), close: () => db.close() };
};

export function closeQuietly(db: HostDatabase | undefined): void {
  try {
    db?.close();
  } catch {
    // Nothing was written; an unclosed read handle goes with the process.
  }
}

/** The size and time of each database and of its write-ahead log, where writes land first. */
export function fileStamps(paths: readonly string[]): string {
  return paths.flatMap((path) => [path, `${path}-wal`]).map((file) => {
    try {
      const info = statSync(file);
      return `${info.size}:${info.mtimeMs}`;
    } catch {
      return '-';
    }
  }).join('|');
}
