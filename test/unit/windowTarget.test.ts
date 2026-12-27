import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import type { WindowEntry } from '../../src/state/windowRegistry';
import { needsYouByWindow, windowOf, windowOfFolder } from '../../src/tools/windowTarget';

const win = (folder: string, since = 1): WindowEntry => ({
  key: folder.toLowerCase().replace(/\\/g, '/'), target: folder, folders: [folder], name: folder.split('\\').pop()!, since, at: 1,
});
const SHOP = win('C:\\work\\webshop', 1);
const API = win('C:\\work\\webshop\\api', 2);
const DOCS = win('C:\\work\\docs', 3);
const ALL = [SHOP, API, DOCS];

const record = (sessionId: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `claude-code:${sessionId}`, source: 'claude-code', sessionId, state: 'working', endsWithQuestion: false,
  activeSubagents: 0, ...over,
});

describe('windowOf', () => {
  it('gives the window whose folder holds the session\'s folder', () => {
    expect(windowOf({ cwd: 'C:\\work\\docs\\guide' }, ALL, undefined, 'win32')).toBe(DOCS);
  });

  it('prefers the deepest folder when windows are nested', () => {
    expect(windowOf({ cwd: 'C:\\work\\webshop\\api\\src' }, ALL, undefined, 'win32')).toBe(API);
    expect(windowOf({ cwd: 'C:\\work\\webshop\\web' }, ALL, undefined, 'win32')).toBe(SHOP);
  });

  it('ignores the spelling of the path', () => {
    expect(windowOf({ cwd: 'c:/WORK/docs/' }, ALL, undefined, 'win32')).toBe(DOCS);
  });

  it('tries the folder the session started in before the one it runs in', () => {
    const moved = { originCwd: 'C:\\work\\docs', cwd: 'C:\\work\\webshop\\.worktrees\\fix', latestCwd: 'C:\\work\\webshop\\api' };
    expect(windowOf(moved, ALL, undefined, 'win32')).toBe(DOCS);
  });

  it('falls back to the folder it runs in when the start folder is in no window', () => {
    expect(windowOf({ cwd: 'C:\\elsewhere', latestCwd: 'C:\\work\\docs' }, ALL, undefined, 'win32')).toBe(DOCS);
  });

  it('never gives this window', () => {
    expect(windowOf({ cwd: 'C:\\work\\docs' }, ALL, DOCS.key, 'win32')).toBeUndefined();
  });

  it('gives no window when this one holds the folder most deeply: a window above it is not the session\'s', () => {
    expect(windowOf({ cwd: 'C:\\work\\webshop\\api\\src' }, ALL, API.key, 'win32')).toBeUndefined();
    expect(windowOf({ cwd: 'C:\\work\\webshop\\api' }, ALL, API.key, 'win32')).toBeUndefined();
  });

  it('gives the window below this one that holds the folder, and the one above for a folder this one does not hold', () => {
    expect(windowOf({ cwd: 'C:\\work\\webshop\\api\\src' }, ALL, SHOP.key, 'win32')).toBe(API);
    expect(windowOf({ cwd: 'C:\\work\\webshop\\web' }, ALL, API.key, 'win32')).toBe(SHOP);
  });

  it('gives nothing for a session with no folder, an empty one, or one in no window', () => {
    expect(windowOf({}, ALL, undefined, 'win32')).toBeUndefined();
    expect(windowOf({ cwd: '' }, ALL, undefined, 'win32')).toBeUndefined();
    expect(windowOf({ cwd: 'C:\\work\\web' }, ALL, undefined, 'win32')).toBeUndefined();
    expect(windowOf({ cwd: 'C:\\work\\docs' }, [], undefined, 'win32')).toBeUndefined();
  });

  it('looks at every folder of a window', () => {
    const two: WindowEntry = { ...DOCS, key: 'c:/work/all.code-workspace', target: 'C:\\work\\all.code-workspace', folders: ['C:\\work\\a', 'C:\\work\\b'] };
    expect(windowOf({ cwd: 'C:\\work\\b\\src' }, [two], undefined, 'win32')).toBe(two);
  });
});

describe('windowOfFolder', () => {
  it('gives the window that holds the folder, deepest first, never this one', () => {
    expect(windowOfFolder('c:/work/webshop/api', ALL, undefined, 'win32')).toBe(API);
    expect(windowOfFolder('c:/work/webshop/api', ALL, API.key, 'win32')).toBeUndefined();
    expect(windowOfFolder('c:/work/webshop/api', ALL, SHOP.key, 'win32')).toBe(API);
    expect(windowOfFolder('', ALL, undefined, 'win32')).toBeUndefined();
  });
});

describe('needsYouByWindow', () => {
  it('counts per window the sessions that need the user', () => {
    const counts = needsYouByWindow([
      record('a', { cwd: 'C:\\work\\docs', state: 'waitingForYou' }),
      record('b', { cwd: 'C:\\work\\docs', state: 'yourTurn' }),
      record('c', { cwd: 'C:\\work\\docs', state: 'working' }),
      record('d', { cwd: 'C:\\work\\webshop\\api', state: 'waitingForYou' }),
      record('e', { cwd: 'C:\\nowhere', state: 'waitingForYou' }),
    ], ALL, 'win32');
    expect([...counts]).toEqual([[DOCS.key, 2], [API.key, 1]]);
  });
});
