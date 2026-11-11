import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TokenCache } from '../../src/sources/claude/tokenCache';

const tokens = (n: number) => ({ input: n, output: n + 1, cacheRead: n + 2, cacheWrite: n + 3 });
const DAY = 24 * 60 * 60_000;
/** Paths shaped like real subagent transcripts; only their hashes may reach the cache file. */
const AGENT_1 = String.raw`C:\Users\dev\.claude\projects\C--work-webshop\s1\subagents\agent-a1.jsonl`;
const AGENT_2 = '/home/dev/.claude/projects/-work-webshop/s1/subagents/agent-a2.jsonl';

async function cacheFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-cache-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'token-cache.json');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TokenCache', () => {
  it('returns a hit only for the same size and mtime', async () => {
    const file = await cacheFile();
    const cache = new TokenCache(file);
    await cache.load();
    cache.set(AGENT_1, 2048, 1731315600123.25, tokens(10));
    await cache.flush();

    const reloaded = new TokenCache(file);
    await reloaded.load();

    expect(reloaded.get(AGENT_1, 2048, 1731315600123.25)).toEqual(tokens(10));
    expect(reloaded.get(AGENT_1, 2049, 1731315600123.25)).toBeUndefined();
    expect(reloaded.get(AGENT_1, 2048, 1731315600124)).toBeUndefined();
    expect(reloaded.get(AGENT_2, 2048, 1731315600123.25)).toBeUndefined();
  });

  it('keeps entries in memory only when it has no file', async () => {
    const cache = new TokenCache();
    await cache.load();

    cache.set(AGENT_1, 10, 20, tokens(1));
    await cache.flush();

    expect(cache.get(AGENT_1, 10, 20)).toEqual(tokens(1));
  });

  it('writes hashes and numbers only', async () => {
    const file = await cacheFile();
    const cache = new TokenCache(file);
    await cache.load();
    cache.set(AGENT_1, 2048, 1731315600123.25, tokens(10));
    cache.set(AGENT_2, 4096, 1731315600999, tokens(20));

    await cache.flush();

    const text = await readFile(file, 'utf8');
    expect(text).not.toContain('\\');
    expect(text).not.toContain('/');
    expect(text).not.toContain('webshop');
    expect(text).not.toContain('.jsonl');
    // Only the cache file is left behind: the temp file was renamed over it.
    expect(await readdir(join(file, '..'))).toEqual(['token-cache.json']);
  });

  it('does not write when nothing changed', async () => {
    const file = await cacheFile();
    const cache = new TokenCache(file);
    await cache.load();

    await cache.flush();

    await expect(readFile(file, 'utf8')).rejects.toThrow();
  });

  it('survives a corrupt file and drops entries older than 30 days', async () => {
    const corrupt = await cacheFile();
    await writeFile(corrupt, '{ "version": 1, "entries": { "ab', 'utf8');
    const fromCorrupt = new TokenCache(corrupt);
    await expect(fromCorrupt.load()).resolves.toBeUndefined();
    expect(fromCorrupt.get(AGENT_1, 1, 1)).toBeUndefined();

    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.UTC(2026, 10, 11, 9, 0, 0);
    const file = await cacheFile();
    const cache = new TokenCache(file);
    await cache.load();
    vi.setSystemTime(now - 31 * DAY);
    cache.set(AGENT_1, 100, 200, tokens(1));
    vi.setSystemTime(now - 29 * DAY);
    cache.set(AGENT_2, 300, 400, tokens(2));
    await cache.flush();

    vi.setSystemTime(now);
    const reloaded = new TokenCache(file);
    await reloaded.load();

    expect(reloaded.get(AGENT_1, 100, 200)).toBeUndefined();
    expect(reloaded.get(AGENT_2, 300, 400)).toEqual(tokens(2));
  });

  it('ignores entries of the wrong shape', async () => {
    const file = await cacheFile();
    const cache = new TokenCache(file);
    await cache.load();
    cache.set(AGENT_1, 100, 200, tokens(1));
    await cache.flush();
    const stored = JSON.parse(await readFile(file, 'utf8')) as { entries: Record<string, Record<string, unknown>> };
    const [key] = Object.keys(stored.entries);
    stored.entries[key!]!.size = '100';
    stored.entries['not-a-hash'] = { size: 1, mtimeMs: 1, seenAt: Date.now(), tokens: tokens(1) };
    await writeFile(file, JSON.stringify(stored), 'utf8');

    const reloaded = new TokenCache(file);
    await reloaded.load();

    expect(reloaded.get(AGENT_1, 100, 200)).toBeUndefined();
  });
});
