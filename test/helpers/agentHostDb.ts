// A stand-in for VS Code's agent-host database: the one table the extension reads, with invented rows.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/** Whether this Node has SQLite built in; without it the tests that need a real database are skipped. */
export const hasSqlite = process.getBuiltinModule?.('node:sqlite') !== undefined;

export interface ChatRow { owner: string; providerData: string }

/**
 * A fresh folder laid out like VS Code's user data, with the database beside the extension's storage folder.
 * Returns that storage folder and the database's path; the folder goes when the test ends.
 */
export function makeAgentHostDb(rows: readonly ChatRow[]): { storage: string; database: string } {
  const root = mkdtempSync(join(tmpdir(), 'rollcall-host-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, 'agent-host.db');
  const sqlite = process.getBuiltinModule('node:sqlite');
  const db = new sqlite.DatabaseSync(database);
  try {
    db.exec('CREATE TABLE chats_v2 (chat_uri TEXT PRIMARY KEY, owner_session_uri TEXT, provider_data TEXT)');
    const insert = db.prepare('INSERT INTO chats_v2 (chat_uri, owner_session_uri, provider_data) VALUES (?, ?, ?)');
    rows.forEach((row, index) => insert.run(`chat-${index}`, row.owner, row.providerData));
  } finally {
    db.close();
  }
  return { storage: join(root, 'publisher.extension'), database };
}
