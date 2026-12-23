import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { readSessionsFrom, splitByWindow } from '../../src/tools/windowScope';

const rec = (id: string, over: Partial<SessionRecord> = {}): SessionRecord =>
  ({ id, source: 'a', sessionId: id, state: 'idle', endsWithQuestion: false, activeSubagents: 0, ...over });

const HERE = ['/work/webshop'];

/** Whether `record` is listed by a window with `folders` open. */
const mine = (record: SessionRecord, folders = HERE, openable = false, platform: NodeJS.Platform = 'linux'): boolean =>
  splitByWindow([record], folders, () => openable, platform).mine.length === 1;

describe('which sessions are a window\'s', () => {
  it('takes a session in the window\'s folder or below it, and no other', () => {
    expect(mine(rec('1', { cwd: '/work/webshop' }))).toBe(true);
    expect(mine(rec('1', { cwd: '/work/webshop/api' }))).toBe(true);
    expect(mine(rec('1', { cwd: '/work/webshop-2' }))).toBe(false);
    expect(mine(rec('1', { cwd: '/work' }))).toBe(false);
  });

  it('takes every session in a window with no folder', () => {
    expect(mine(rec('1', { cwd: '/elsewhere' }), [])).toBe(true);
  });

  it('takes a closed card, which the window remembered itself', () => {
    expect(mine(rec('1', { state: 'closed', cwd: '/elsewhere' }))).toBe(true);
  });

  it('takes a session the window can open, wherever it runs', () => {
    expect(mine(rec('1', { cwd: '/elsewhere' }), HERE, true)).toBe(true);
  });

  it('takes a session whose folder is not known', () => {
    expect(mine(rec('1'))).toBe(true);
    expect(mine(rec('1', { cwd: '' }))).toBe(true);
  });

  it('goes by the folder a session started in, not the one it moved to', () => {
    expect(mine(rec('1', { originCwd: '/work/webshop', cwd: '/work/webshop-fix' }))).toBe(true);
    expect(mine(rec('1', { originCwd: '/work/other', cwd: '/work/webshop' }))).toBe(false);
  });

  it('takes a session that started here or runs here now', () => {
    expect(mine(rec('1', { cwd: '/elsewhere', latestCwd: '/work/webshop' }))).toBe(true);
    expect(mine(rec('1', { cwd: '/work/webshop', latestCwd: '/elsewhere' }))).toBe(true);
    expect(mine(rec('1', { cwd: '/elsewhere', latestCwd: '/elsewhere/too' }))).toBe(false);
  });

  it('ignores the case of a Windows path', () => {
    const back = (...parts: string[]): string => parts.join(String.fromCharCode(92));
    expect(mine(rec('1', { cwd: back('c:', 'Work', 'WebShop') }), [back('C:', 'work', 'webshop')], false, 'win32')).toBe(true);
  });

  it('keeps a session it has seen in its folder, wherever the session goes afterwards', () => {
    const kept = new Set<string>();
    const split = (record: SessionRecord) => splitByWindow([record], HERE, () => false, 'linux', kept).mine.length;

    expect(split(rec('1', { cwd: '/work/webshop' }))).toBe(1);
    expect(split(rec('1', { cwd: '/work/webshop-fix' }))).toBe(1);
    expect(split(rec('2', { cwd: '/work/webshop-fix' }))).toBe(0);
  });

  it('does not keep a session it listed without seeing it in its folder', () => {
    const kept = new Set<string>();
    const split = (record: SessionRecord, openable: boolean) =>
      splitByWindow([record], HERE, () => openable, 'linux', kept).mine.length;

    expect(split(rec('1'), false)).toBe(1);
    expect(split(rec('2', { cwd: '/elsewhere' }), true)).toBe(1);
    expect(split(rec('1', { cwd: '/elsewhere' }), false)).toBe(0);
    expect(split(rec('2', { cwd: '/elsewhere' }), false)).toBe(0);
  });

  it('keeps the order of both halves', () => {
    const records = [rec('1', { cwd: '/x' }), rec('2', { cwd: '/work/webshop' }), rec('3', { cwd: '/y' }), rec('4')];
    const split = splitByWindow(records, HERE, () => false, 'linux');
    expect(split.mine.map((r) => r.id)).toEqual(['2', '4']);
    expect(split.others.map((r) => r.id)).toEqual(['1', '3']);
  });

  it('lists every window\'s only when the setting says exactly that', () => {
    expect(readSessionsFrom('allWindows')).toBe('allWindows');
    for (const value of ['thisWindow', undefined, 'all', 3]) expect(readSessionsFrom(value)).toBe('thisWindow');
  });
});
