import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { groupByFolder } from '../../src/tools/windowGroups';

const rec = (id: string, over: Partial<SessionRecord>): SessionRecord =>
  ({ id, source: 'a', sessionId: id, state: 'idle', endsWithQuestion: false, activeSubagents: 0, ...over });

const none = (): undefined => undefined;

describe('the groups of other windows\' sessions', () => {
  it('is one per folder, in the order of the headings, with the records in the order given', () => {
    const groups = groupByFolder(
      [rec('1', { cwd: '/w/zeta' }), rec('2', { cwd: '/w/alpha' }), rec('3', { cwd: '/w/zeta/' })], 'linux', none,
    );
    expect(groups).toMatchObject([{ folder: 'alpha', ids: ['2'] }, { folder: 'zeta', ids: ['1', '3'] }]);
  });

  it('does not move a group when its repository\'s name arrives', () => {
    const records = [rec('1', { cwd: '/w/alpha' }), rec('2', { cwd: '/w/beta' })];
    const late = groupByFolder(records, 'linux', (folder) => (folder === '/w/beta' ? 'aaa' : undefined));
    expect(late.map((g) => g.folder)).toEqual(['alpha', 'beta']);
  });

  it('keeps two folders of one name apart', () => {
    const groups = groupByFolder([rec('1', { cwd: '/a/api' }), rec('2', { cwd: '/b/api' })], 'linux', none);
    expect(groups.map((g) => [g.folder, g.ids])).toEqual([['api', ['1']], ['api', ['2']]]);
  });

  it('goes by where the session runs now, else where it started', () => {
    const groups = groupByFolder([
      rec('1', { originCwd: '/w/start', cwd: '/w/moved' }), rec('2', { cwd: '/w/first', latestCwd: '/w/later' }),
    ], 'linux', none);
    expect(groups.map((g) => g.folder)).toEqual(['later', 'start']);
  });

  it('reads Windows paths, ignoring their case', () => {
    const back = (...parts: string[]): string => parts.join(String.fromCharCode(92));
    const groups = groupByFolder([rec('1', { cwd: back('c:', 'w', 'Shop') }), rec('2', { cwd: back('C:', 'w', 'shop') })], 'win32', none);
    expect(groups).toMatchObject([{ folder: 'Shop', ids: ['1', '2'] }]);
  });

  it('names the repository unless it is the folder\'s own name', () => {
    const repoOf = (folder: string): string | undefined => (folder.endsWith('pas') ? 'identity' : 'Webshop');
    const groups = groupByFolder([rec('1', { cwd: '/w/pas' }), rec('2', { cwd: '/w/webshop' })], 'linux', repoOf);
    expect(groups).toMatchObject([{ folder: 'pas', repo: 'identity', ids: ['1'] }, { folder: 'webshop', ids: ['2'] }]);
    expect(groups[1]?.repo).toBeUndefined();
  });

  it('marks only the folders a window is known to have open', () => {
    const groups = groupByFolder(
      [rec('1', { cwd: '/w/alpha' }), rec('2', { cwd: '/w/beta' })], 'linux', none, (folder) => folder === '/w/beta',
    );
    expect(groups.map((g) => [g.folder, g.reachable])).toEqual([['alpha', undefined], ['beta', true]]);
    expect('reachable' in groups[0]!).toBe(false);
  });

  it('marks none when nothing says which folders are open', () => {
    expect(groupByFolder([rec('1', { cwd: '/w/alpha' })], 'linux', none)[0]).not.toHaveProperty('reachable');
  });
});
