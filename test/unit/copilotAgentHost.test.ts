// VS Code's own record of a Chat view session: the link its opener takes, and the lookup in the agent host's database.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  agentHostDbPaths, findHostSession, findSdkSession, hostSessionLink, UNREAD_MAX_AGE_MS, UnreadRecord, unreadSessions, type HostDatabase,
} from '../../src/tools/copilot/agentHost';
import { chatOf, hasSqlite, makeAgentHostDb } from '../helpers/agentHostDb';

const ON_DISK = 'disk-session-1';
const OWNER = 'copilotcli:/host-session-1';
const data = (sdkSessionId: string): string => JSON.stringify({ sdkSessionId, model: { id: 'some-model' } });

function database(rows: unknown[], over: Partial<HostDatabase> = {}) {
  return { rows: vi.fn(() => rows), close: vi.fn(), ...over };
}

describe('hostSessionLink', () => {
  it('turns the host session into the link VS Code opens in its Chat view', () => {
    expect(hostSessionLink(OWNER)).toBe('agent-host-session://copilotcli/host-session-1');
  });

  it.each(['', 'copilotcli:/', 'copilotcli://remote/host-session-1', 'copilotcli:/a/b', 'copilotcli:/host?chat=1', 'no-scheme'])(
    'makes no link of %j, which the plain form does not cover', (owner) => {
      expect(hostSessionLink(owner)).toBeUndefined();
    },
  );
});

describe('agentHostDbPaths', () => {
  it('looks beside the extension\'s storage folder', () => {
    expect(agentHostDbPaths(join('data', 'User', 'globalStorage', 'publisher.extension')))
      .toEqual([join('data', 'User', 'globalStorage', 'agent-host.db')]);
  });

  it('looks nowhere without a storage folder', () => {
    expect(agentHostDbPaths('')).toEqual([]);
  });

  it('also looks in the default profile from a profile of its own', () => {
    expect(agentHostDbPaths(join('data', 'User', 'profiles', 'p1', 'globalStorage', 'publisher.extension'))).toEqual([
      join('data', 'User', 'profiles', 'p1', 'globalStorage', 'agent-host.db'),
      join('data', 'User', 'globalStorage', 'agent-host.db'),
    ]);
  });
});

describe('findHostSession', () => {
  it('names the host session whose chat runs the session on disk', () => {
    const db = database([{ owner: 'copilotcli:/another', data: data('disk-session-12') }, { owner: OWNER, data: data(ON_DISK) }]);
    expect(findHostSession(['a.db'], ON_DISK, () => db)).toBe(OWNER);
    expect(db.close).toHaveBeenCalledOnce();
  });

  it('finds nothing in rows of another shape', () => {
    const rows = [{ owner: OWNER, data: 'not json' }, { owner: 7, data: data(ON_DISK) }, { owner: OWNER, data: null }, null];
    expect(findHostSession(['a.db'], ON_DISK, () => database(rows))).toBeUndefined();
  });

  it('goes on to the next place when one cannot be read, and closes what it opened', () => {
    const broken = database([], { rows: vi.fn(() => { throw new Error('no such table'); }) });
    const good = database([{ owner: OWNER, data: data(ON_DISK) }]);
    const open = vi.fn((path: string) => {
      if (path === 'missing.db') throw new Error('unable to open');
      return path === 'broken.db' ? broken : good;
    });
    expect(findHostSession(['missing.db', 'broken.db', 'good.db'], ON_DISK, open)).toBe(OWNER);
    expect(broken.close).toHaveBeenCalledOnce();
  });

  it('never asks for an id that is not a session folder\'s name', () => {
    const open = vi.fn(() => database([]));
    expect(findHostSession(['a.db'], 'x%', open)).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it.skipIf(!hasSqlite)('reads a real database, and only reads', () => {
    const { database: path } = makeAgentHostDb([
      chatOf('disk-session-2', 'another'), chatOf(ON_DISK), { owner: 'copilotcli:/no-runtime', providerData: '{}' },
    ]);
    expect(findHostSession([path], ON_DISK)).toBe(OWNER);
    expect(findHostSession([path], 'disk-session-9')).toBeUndefined();
  });

  it.skipIf(!hasSqlite)('does not name the session of a chat VS Code has deleted', () => {
    const { database: path } = makeAgentHostDb([chatOf(ON_DISK, 'gone', { tombstoned: true })]);
    expect(findHostSession([path], ON_DISK)).toBeUndefined();
    const both = makeAgentHostDb([chatOf(ON_DISK, 'gone', { tombstoned: true }), chatOf(ON_DISK), chatOf(ON_DISK, 'archived', { archived: true })]);
    expect(findHostSession([both.database], ON_DISK)).toBe(OWNER);
  });

  it.skipIf(!hasSqlite)('leaves no file beside a write-ahead database that nobody holds', () => {
    const { database: path } = makeAgentHostDb([chatOf(ON_DISK, 'host-session-1', { unread: true })], { wal: true });
    expect(findHostSession([path], ON_DISK)).toBe(OWNER);
    expect(unreadSessions([path])).toEqual([ON_DISK]);
    expect(readdirSync(dirname(path))).toEqual(['agent-host.db']);
  });

  it.skipIf(!hasSqlite)('sees what a writer that holds the database has not folded back into it yet', () => {
    const { database: path } = makeAgentHostDb([], { wal: true });
    const writer = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(path);
    try {
      writer.prepare('INSERT INTO chats_v2 VALUES (?, ?, ?, 0, 0, 0)').run('late', OWNER, data(ON_DISK));
      expect(readdirSync(dirname(path)).sort()).toEqual(['agent-host.db', 'agent-host.db-shm', 'agent-host.db-wal']);
      expect(findHostSession([path], ON_DISK)).toBe(OWNER);
    } finally {
      writer.close();
    }
  });

  it.skipIf(!hasSqlite)('creates no database where there is none', () => {
    const { database: path } = makeAgentHostDb([]);
    const missing = join(path, '..', 'not-there.db');
    expect(findHostSession([missing], ON_DISK)).toBeUndefined();
    expect(existsSync(missing)).toBe(false);
  });
});

describe('findSdkSession', () => {
  it.skipIf(!hasSqlite)('names the session on disk that a host session runs, unless VS Code deleted the chat', () => {
    const { database: path } = makeAgentHostDb([
      chatOf('disk-session-2', 'another'), chatOf(ON_DISK), chatOf('disk-session-3', 'gone', { tombstoned: true }),
      { owner: 'copilotcli:/no-runtime', providerData: '{}' },
    ]);
    expect(findSdkSession([path], OWNER)).toBe(ON_DISK);
    expect(findSdkSession([path], 'copilotcli:/gone')).toBeUndefined();
    expect(findSdkSession([path], 'copilotcli:/no-runtime')).toBeUndefined();
    expect(findSdkSession([path], 'copilotcli:/nobody')).toBeUndefined();
  });

  it('names none when the record cannot be read', () => {
    expect(findSdkSession(['a.db'], OWNER, () => { throw new Error('unable to open'); })).toBeUndefined();
  });
});

describe('unreadSessions', () => {
  it('names the sessions on disk whose chat VS Code shows as unread', () => {
    const rows = [{ data: data(ON_DISK) }, { data: '{}' }, { data: 'not json' }, { data: data('x%') }, null, { data: data('disk-session-2') }];
    expect(unreadSessions(['a.db'], () => database(rows))).toEqual([ON_DISK, 'disk-session-2']);
  });

  it('puts together what every database it can read names', () => {
    const open = (path: string) => {
      if (path === 'missing.db') throw new Error('unable to open');
      return database([{ data: data(path === 'profile.db' ? ON_DISK : 'disk-session-2') }, { data: data(ON_DISK) }]);
    };
    expect(unreadSessions(['missing.db', 'profile.db', 'default.db'], open)).toEqual([ON_DISK, 'disk-session-2']);
  });

  it('names none when the record cannot be read', () => {
    expect(unreadSessions(['a.db'], () => { throw new Error('unable to open'); })).toEqual([]);
  });

  it.skipIf(!hasSqlite)('leaves out a chat that is read, archived or deleted', () => {
    const { database: path } = makeAgentHostDb([
      chatOf(ON_DISK, 'h1', { unread: true }), chatOf('disk-session-2', 'h2'), chatOf('disk-session-3', 'h3', { unread: true, archived: true }),
      chatOf('disk-session-4', 'h4', { unread: true, tombstoned: true }),
    ]);
    expect(unreadSessions([path])).toEqual([ON_DISK]);
  });
});

describe('UnreadRecord', () => {
  /** A record over a database that answers `ids`, with a clock and a file stamp the test moves. */
  function record() {
    const state = { ids: [ON_DISK], stamp: 'a', now: 1000 };
    const open = vi.fn(() => database(state.ids.map((id) => ({ data: data(id) }))));
    return { state, open, unread: new UnreadRecord(['a.db'], open, () => state.stamp, () => state.now) };
  }

  it('asks the database again only when its files changed, when told to, or after a while', () => {
    const { state, open, unread } = record();
    expect(unread.read(false)).toEqual([ON_DISK]);
    expect(unread.read(false)).toEqual([ON_DISK]);
    expect(open).toHaveBeenCalledTimes(1);
    state.ids = [];
    expect(unread.read(false)).toEqual([ON_DISK]);
    state.stamp = 'b';
    expect(unread.read(false)).toEqual([]);
    state.ids = [ON_DISK];
    expect(unread.read(true)).toEqual([ON_DISK]);
    state.ids = [];
    state.now += UNREAD_MAX_AGE_MS;
    expect(unread.read(false)).toEqual([]);
    expect(open).toHaveBeenCalledTimes(4);
  });
});
