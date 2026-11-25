// A stand-in for VS Code's agent-host database: the two tables the extension reads, with invented rows.
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/** Whether this Node has SQLite built in; without it the tests that need a real database are skipped. */
export const hasSqlite = process.getBuiltinModule?.('node:sqlite') !== undefined;

/**
 * One chat as VS Code records it. A chat is read, kept and present unless a row says otherwise. `parent`: a chat
 * started from another one's tool call. `title`: the title VS Code gives the chat's session, kept with the session.
 */
export interface ChatRow {
  owner: string; providerData: string; unread?: boolean; archived?: boolean; tombstoned?: boolean; parent?: string; title?: string;
}

/** The chat of the session `sdkSessionId` on disk, run by the host session `hostId`. */
export const chatOf = (sdkSessionId: string, hostId = 'host-session-1', over: Partial<ChatRow> = {}): ChatRow => ({
  owner: `copilotcli:/${hostId}`, providerData: JSON.stringify({ sdkSessionId, model: { id: 'some-model' } }), ...over,
});

const flag = (on: boolean | undefined): number => (on === true ? 1 : 0);

/**
 * A fresh folder laid out like VS Code's user data, with the database beside the extension's storage folder.
 * Returns that storage folder and the database's path; the folder goes when the test ends. `wal`: in write-ahead
 * mode, as VS Code keeps it; closing the last connection leaves the database file alone.
 */
export function makeAgentHostDb(rows: readonly ChatRow[], { wal = false } = {}): { storage: string; database: string } {
  const root = mkdtempSync(join(tmpdir(), 'rollcall-host-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, 'agent-host.db');
  const sqlite = process.getBuiltinModule('node:sqlite');
  const db = new sqlite.DatabaseSync(database);
  try {
    if (wal) db.exec('PRAGMA journal_mode=WAL');
    db.exec('CREATE TABLE chats_v2 (chat_uri TEXT PRIMARY KEY, owner_session_uri TEXT, parent_chat TEXT, provider_data TEXT, is_read INTEGER, archived INTEGER, tombstoned INTEGER)');
    db.exec('CREATE TABLE sessions_v2 (session_uri TEXT PRIMARY KEY, payload TEXT)');
    const insert = db.prepare('INSERT INTO chats_v2 VALUES (?, ?, ?, ?, ?, ?, ?)');
    const session = db.prepare('INSERT OR REPLACE INTO sessions_v2 VALUES (?, ?)');
    rows.forEach((row, index) => {
      insert.run(`chat-${index}`, row.owner, row.parent ?? null, row.providerData, flag(row.unread !== true), flag(row.archived), flag(row.tombstoned));
      if (row.title !== undefined) session.run(row.owner, JSON.stringify({ data: { summary: row.title, titleSource: 'auto' }, payloadVersion: 1 }));
    });
  } finally {
    db.close();
  }
  return { storage: join(root, 'publisher.extension'), database };
}

/**
 * A fresh folder laid out like a window's storage, with a `state.vscdb` holding `values`. Returns the folder an
 * extension of that window gets as its own, and the file. `writtenSecondsAgo` sets the file's time back, as if VS
 * Code had last saved the window that long ago.
 */
export function makeWindowState(values: Record<string, string>, writtenSecondsAgo = 0): { workspaceStorage: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), 'rollcall-window-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'state.vscdb');
  const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file);
  try {
    db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    const insert = db.prepare('INSERT INTO ItemTable VALUES (?, ?)');
    for (const [key, value] of Object.entries(values)) insert.run(key, value);
  } finally {
    db.close();
  }
  const written = new Date(Date.now() - writtenSecondsAgo * 1000);
  utimesSync(file, written, written);
  return { workspaceStorage: join(root, 'publisher.extension'), file };
}
