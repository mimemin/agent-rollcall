// VS Code's own record of a Chat view session: the link its opener takes, and the lookup in the agent host's database.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { agentHostDbPaths, findHostSession, hostSessionLink, type HostDatabase } from '../../src/tools/copilot/agentHost';
import { hasSqlite, makeAgentHostDb } from '../helpers/agentHostDb';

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
      { owner: 'copilotcli:/another', providerData: data('disk-session-2') },
      { owner: OWNER, providerData: data(ON_DISK) },
      { owner: 'copilotcli:/no-runtime', providerData: '{}' },
    ]);
    expect(findHostSession([path], ON_DISK)).toBe(OWNER);
    expect(findHostSession([path], 'disk-session-9')).toBeUndefined();
  });

  it.skipIf(!hasSqlite)('creates no database where there is none', () => {
    const { database: path } = makeAgentHostDb([]);
    const missing = join(path, '..', 'not-there.db');
    expect(findHostSession([missing], ON_DISK)).toBeUndefined();
    expect(existsSync(missing)).toBe(false);
  });
});
