import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { resolveClaudeHome } from '../../src/sources/claude/paths';
import { isPidAlive, parseRegistryEntry, readRegistry } from '../../src/sources/claude/registry';
import { makeClaudeHome, type FakeSession } from '../helpers/claudeHome';

/** A synthetic Claude home that is removed when the test finishes, pass or fail. */
async function home(sessions: FakeSession[]): Promise<string> {
  const made = await makeClaudeHome(sessions);
  onTestFinished(made.cleanup);
  return made.home;
}

describe('resolveClaudeHome', () => {
  it('prefers the setting, then CLAUDE_CONFIG_DIR, then ~/.claude', () => {
    expect(resolveClaudeHome('D:\\x', { CLAUDE_CONFIG_DIR: 'E:\\y' }, 'C:\\Users\\dev')).toBe('D:\\x');
    expect(resolveClaudeHome('', { CLAUDE_CONFIG_DIR: 'E:\\y' }, 'C:\\Users\\dev')).toBe('E:\\y');
    expect(resolveClaudeHome(undefined, {}, 'C:\\Users\\dev')).toBe(join('C:\\Users\\dev', '.claude'));
  });
});

describe('parseRegistryEntry', () => {
  it('keeps known fields, and marks a status it does not know instead of keeping it', () => {
    expect(parseRegistryEntry('{"pid":7,"sessionId":"s","status":"sleeping","name":"webshop-07"}'))
      .toEqual({ pid: 7, sessionId: 's', name: 'webshop-07', statusUnknown: true });
  });

  it('keeps the version, and says when the status is a word it does not know', () => {
    const base = { pid: 10, sessionId: 'a1b2', kind: 'interactive', version: '2.1.327' };
    expect(parseRegistryEntry(JSON.stringify({ ...base, status: 'idle' }))).toEqual({ ...base, status: 'idle' });
    expect(parseRegistryEntry(JSON.stringify({ ...base, status: 'thinking' }))).toEqual({ ...base, statusUnknown: true });
    expect(parseRegistryEntry(JSON.stringify({ ...base, status: 7 }))).toEqual({ ...base, statusUnknown: true });
    expect(parseRegistryEntry(JSON.stringify(base))).toEqual(base);
  });

  it('returns undefined for malformed JSON or missing ids', () => {
    expect(parseRegistryEntry('{')).toBeUndefined();
    expect(parseRegistryEntry('{"pid":"7","sessionId":"s"}')).toBeUndefined();
  });

  it('skips an entry whose session id is not a plain id', () => {
    for (const bad of ['../escape', 'a/b', 'a\\\\b', 'a.b', 'a b', 'x'.repeat(129)]) {
      expect(parseRegistryEntry(`{"pid":7,"sessionId":"${bad}"}`), bad).toBeUndefined();
    }
    expect(parseRegistryEntry('{"pid":7,"sessionId":"00000000-0000-4000-8000-000000000001"}'))
      .toEqual({ pid: 7, sessionId: '00000000-0000-4000-8000-000000000001' });
  });
});

describe('isPidAlive', () => {
  it('reports this process as alive', () => {
    expect(isPidAlive(process.pid)).toBe(true);
  });
});

describe('readRegistry', () => {
  it('lists only live interactive sessions', async () => {
    const dir = await home([
      { pid: 1, sessionId: 's-1', name: 'webshop-01' },
      { pid: 2, sessionId: 's-2', name: 'webshop-02' },
      { pid: 3, sessionId: 's-3', name: 'webshop-03', kind: 'headless' },
    ]);

    expect((await readRegistry(dir, (pid) => pid !== 2)).map((e) => e.pid)).toEqual([1]);
  });

  it('never opens key files or directories, and tolerates a missing folder', async () => {
    const dir = await home([{ pid: 1, sessionId: 's-1', name: 'webshop-01' }]);
    await writeFile(join(dir, 'sessions', '1.abc.key'), 'not json', 'utf8');
    // A key file whose content would parse as an entry: it must still never be read.
    await writeFile(join(dir, 'sessions', '5.abc.key'), '{"pid":5,"sessionId":"s-5","kind":"interactive"}', 'utf8');
    await mkdir(join(dir, 'sessions', '9.json'));

    expect((await readRegistry(dir, () => true)).map((e) => e.pid)).toEqual([1]);
    expect(await readRegistry(join(dir, 'nope'), () => true)).toEqual([]);
  });
});
