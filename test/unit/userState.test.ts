import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { UserStateStore } from '../../src/state/userState';

// `rename` passes through to the real one unless a test makes it fail.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, rename: vi.fn(real.rename) };
});

const busy = (code: string) => Object.assign(new Error(`${code}: file in use`), { code });

afterEach(async () => {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(rename).mockReset().mockImplementation(real.rename);
});

async function stateFile(...sub: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-state-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, ...sub, 'state.json');
}

/** A store that is disposed when the test finishes, so no watcher or timer outlives it. */
async function openStore(file: string, now: () => number = () => 1_000, resyncMs?: number): Promise<UserStateStore> {
  const store = new UserStateStore(file, now, resyncMs);
  onTestFinished(() => store.dispose());
  await store.load();
  return store;
}

/** Resolves on the store's next change event; rejects when none arrives within `ms`. */
function nextChange(store: UserStateStore, ms = 2_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      sub.dispose();
      reject(new Error(`no change event within ${ms} ms`));
    }, ms);
    const sub = store.onDidChange(() => {
      clearTimeout(timer);
      sub.dispose();
      resolve();
    });
  });
}

const readJson = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

describe('UserStateStore', () => {
  it('treats sessions that were idle before first run as seen', async () => {
    const file = await stateFile();
    const store = await openStore(file, () => 1_000);

    expect(store.seenAt('claude-code:old')).toBe(1_000);
    expect(await readJson(file)).toEqual({ version: 1, baselineAt: 1_000, seen: {}, order: [] });
  });

  it('remembers a seen mark and the order across instances', async () => {
    const file = await stateFile();
    const first = await openStore(file, () => 1_000);
    await first.markSeen('claude-code:a', 5_000);
    await first.setOrder(['claude-code:b', 'claude-code:a']);

    const second = await openStore(file, () => 9_999);

    expect(second.seenAt('claude-code:a')).toBe(5_000);
    expect(second.seenAt('claude-code:b')).toBe(1_000);
    expect(second.order()).toEqual(['claude-code:b', 'claude-code:a']);
    expect(await readJson(file)).toEqual({
      version: 1, baselineAt: 1_000, seen: { 'claude-code:a': 5_000 }, order: ['claude-code:b', 'claude-code:a'],
    });
  });

  it('tells a second store about a change within two seconds', async () => {
    const file = await stateFile();
    const first = await openStore(file);
    const second = await openStore(file);
    let events = 0;
    second.onDidChange(() => events++);

    const seen = nextChange(second);
    await first.markSeen('claude-code:a', 5_000);
    await seen;
    expect(second.seenAt('claude-code:a')).toBe(5_000);

    const ordered = nextChange(second);
    await first.setOrder(['claude-code:a', 'claude-code:b']);
    await ordered;
    expect(second.order()).toEqual(['claude-code:a', 'claude-code:b']);
    // One event per change: the extra watcher notifications for each rename found nothing new.
    expect(events).toBe(2);
  });

  it('recovers from a corrupt file', async () => {
    const file = await stateFile();
    await writeFile(file, '{', 'utf8');

    const store = await openStore(file, () => 2_000);

    expect(store.seenAt('claude-code:x')).toBe(2_000);
    expect(store.order()).toEqual([]);
    expect(await readJson(file)).toEqual({ version: 1, baselineAt: 2_000, seen: {}, order: [] });
  });

  it.each([
    ['an array', '[]'],
    ['another version', JSON.stringify({ version: 2, baselineAt: 10, seen: {}, order: [] })],
    ['a missing baseline', JSON.stringify({ version: 1, seen: { 'claude-code:a': 5 }, order: [] })],
    ['a null', 'null'],
  ])('treats a file holding %s as empty state with a fresh baseline', async (_name, text) => {
    const file = await stateFile();
    await writeFile(file, text, 'utf8');

    const store = await openStore(file, () => 3_000);

    expect(store.seenAt('claude-code:a')).toBe(3_000);
    expect(await readJson(file)).toEqual({ version: 1, baselineAt: 3_000, seen: {}, order: [] });
  });

  it('drops wrong-shaped entries and keeps the rest', async () => {
    const file = await stateFile();
    await writeFile(file, JSON.stringify({
      version: 1, baselineAt: 1_000,
      seen: { 'claude-code:a': 5_000, 'claude-code:b': 'soon', 'claude-code:c': null },
      order: ['claude-code:a', 7, 'claude-code:a', 'claude-code:c'],
    }), 'utf8');

    const store = await openStore(file);

    expect(store.seenAt('claude-code:a')).toBe(5_000);
    expect(store.seenAt('claude-code:b')).toBe(1_000);
    expect(store.order()).toEqual(['claude-code:a', 'claude-code:c']);
  });

  it('prunes only when more than 500 ids are stored', async () => {
    const seed = async (count: number): Promise<string> => {
      const file = await stateFile();
      const seen = Object.fromEntries(Array.from({ length: count }, (_, i) => [`claude-code:s${i}`, 2_000 + i]));
      await writeFile(file, JSON.stringify({ version: 1, baselineAt: 1_000, seen, order: ['claude-code:s0', 'claude-code:s1'] }), 'utf8');
      return file;
    };

    const atLimit = await seed(500);
    const keep = await openStore(atLimit);
    await keep.prune(['claude-code:s1']);
    expect(Object.keys((await readJson(atLimit)).seen as object)).toHaveLength(500);
    expect(keep.seenAt('claude-code:s0')).toBe(2_000);

    const overLimit = await seed(501);
    const prune = await openStore(overLimit);
    await prune.prune(['claude-code:s1', 'claude-code:s7']);
    expect(prune.seenAt('claude-code:s0')).toBe(1_000);
    expect(prune.seenAt('claude-code:s1')).toBe(2_001);
    expect(prune.order()).toEqual(['claude-code:s1']);
    expect(await readJson(overLimit)).toEqual({
      version: 1, baselineAt: 1_000, seen: { 'claude-code:s1': 2_001, 'claude-code:s7': 2_007 }, order: ['claude-code:s1'],
    });
  });

  it('keeps the seen mark another window wrote since this one last read the file', async () => {
    const file = await stateFile();
    const first = await openStore(file);
    const second = await openStore(file);

    await first.markSeen('claude-code:a', 5_000);
    await second.markSeen('claude-code:b', 6_000);

    expect((await readJson(file)).seen).toEqual({ 'claude-code:a': 5_000, 'claude-code:b': 6_000 });
    expect(second.seenAt('claude-code:a')).toBe(5_000);
  });

  it('keeps both seen marks when two windows write at the same time', async () => {
    const file = await stateFile();
    const first = await openStore(file, () => 1_000, 200);
    const second = await openStore(file, () => 1_000, 200);

    await Promise.all([first.markSeen('claude-code:a', 5_000), second.markSeen('claude-code:b', 6_000)]);

    await vi.waitFor(async () => {
      expect((await readJson(file)).seen).toEqual({ 'claude-code:a': 5_000, 'claude-code:b': 6_000 });
      expect(first.seenAt('claude-code:b')).toBe(6_000);
      expect(second.seenAt('claude-code:a')).toBe(5_000);
    }, { timeout: 2_000, interval: 50 });
  });

  it('merges a later seen mark, the earlier baseline and the last written order', async () => {
    const file = await stateFile();
    const store = await openStore(file, () => 4_000);
    await store.markSeen('claude-code:a', 5_000);
    await store.setOrder(['claude-code:a']);
    // Another window's write: an older mark for a, a newer one for b, an earlier baseline, its own order.
    await writeFile(file, JSON.stringify({
      version: 1, baselineAt: 2_000, seen: { 'claude-code:a': 4_500, 'claude-code:b': 7_000 }, order: ['claude-code:b', 'claude-code:a'],
    }), 'utf8');

    await store.markSeen('claude-code:c', 8_000);

    expect(await readJson(file)).toEqual({
      version: 1, baselineAt: 2_000,
      seen: { 'claude-code:a': 5_000, 'claude-code:b': 7_000, 'claude-code:c': 8_000 },
      order: ['claude-code:b', 'claude-code:a'],
    });
    expect(store.seenAt('claude-code:x')).toBe(2_000);
  });

  it('ignores a seen mark that is not later than the stored one', async () => {
    const file = await stateFile();
    const store = await openStore(file, () => 1_000);
    await store.markSeen('claude-code:a', 5_000);
    const before = await stat(file);
    let events = 0;
    store.onDidChange(() => events++);

    await store.markSeen('claude-code:a', 5_000);
    await store.markSeen('claude-code:a', 4_000);
    await store.markSeen('claude-code:b', 900); // older than the baseline it already counts as seen at

    expect(events).toBe(0);
    expect(store.seenAt('claude-code:a')).toBe(5_000);
    expect(store.seenAt('claude-code:b')).toBe(1_000);
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
  });

  it('fires once for its own change', async () => {
    const file = await stateFile();
    const store = await openStore(file);
    let events = 0;
    store.onDidChange(() => events++);

    await store.markSeen('claude-code:a', 5_000);
    await store.setOrder(['claude-code:a']);
    await store.setOrder(['claude-code:a']);

    expect(events).toBe(2);
  });

  it('retries a rename that another process blocks for a moment', async () => {
    const file = await stateFile();
    const store = await openStore(file);
    vi.mocked(rename).mockRejectedValueOnce(busy('EPERM')).mockRejectedValueOnce(busy('EBUSY'));

    await store.markSeen('claude-code:a', 5_000);

    expect((await readJson(file)).seen).toEqual({ 'claude-code:a': 5_000 });
  });

  it('gives up on a rename that stays blocked without throwing, and writes at the next change', async () => {
    const file = await stateFile();
    const store = await openStore(file);
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockRejectedValue(busy('EPERM'));

    await expect(store.markSeen('claude-code:a', 5_000)).resolves.toBeUndefined();
    expect(store.seenAt('claude-code:a')).toBe(5_000);
    expect((await readJson(file)).seen).toEqual({});
    expect((await readdir(dirname(file))).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    vi.mocked(rename).mockImplementation(real.rename);
    await store.markSeen('claude-code:b', 6_000);

    expect((await readJson(file)).seen).toEqual({ 'claude-code:a': 5_000, 'claude-code:b': 6_000 });
  });

  it('creates the folder the file lives in', async () => {
    const file = await stateFile('globalStorage', 'agent-rollcall');

    await openStore(file);

    expect(await readJson(file)).toEqual({ version: 1, baselineAt: 1_000, seen: {}, order: [] });
  });

  it('can be disposed more than once, and stops talking after that', async () => {
    const file = await stateFile();
    const store = await openStore(file);
    let events = 0;
    store.onDidChange(() => events++);

    store.dispose();
    store.dispose();
    await store.markSeen('claude-code:a', 5_000);
    await store.setOrder(['claude-code:a']);
    await store.prune([]);

    expect(events).toBe(0);
    expect(() => store.dispose()).not.toThrow();
  });

  it('loads nothing and watches nothing when disposed before load', async () => {
    const file = await stateFile();
    const store = new UserStateStore(file, () => 1_000);
    store.dispose();

    await expect(store.load()).resolves.toBeUndefined();
  });
});
