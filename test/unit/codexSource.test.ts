import { appendFile, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexSource, STALE_MS } from '../../src/sources/codex/codexSource';
import { dayFolder, resolveCodexHome, threadTime } from '../../src/sources/codex/paths';
import {
  execCall, finishedTurn, meta, ms, taskStarted, THREAD, toJsonl, userText,
} from '../helpers/codexLines';

let home: string | undefined;
afterEach(async () => {
  if (home !== undefined) await rm(home, { recursive: true, force: true });
  home = undefined;
});

async function codexHome(): Promise<string> {
  home = await mkdtemp(join(tmpdir(), 'codex-home-'));
  await mkdir(join(home, 'thread-writer-locks'), { recursive: true });
  await writeFile(join(home, 'thread-writer-locks', '.coordination.lock'), '');
  return home;
}

/** Writes a session file in the day folder of `ms(0)`, and its lock unless `lock` is false. */
async function session(root: string, lines: object[], { thread = THREAD, lock = true } = {}): Promise<string> {
  const folder = dayFolder(root, ms(0));
  await mkdir(folder, { recursive: true });
  const path = join(folder, `rollout-2026-11-17T09-00-00-${thread}.jsonl`);
  await writeFile(path, toJsonl(lines), 'utf8');
  if (lock) await writeFile(join(root, 'thread-writer-locks', `${thread}.lock`), '');
  return path;
}

function source(root: string, seen: Record<string, number> = {}, now = ms(60)): CodexSource {
  return new CodexSource({ home: root, seenAt: (id) => seen[id], now: () => now, pollMs: 0 });
}

describe('CodexSource', () => {
  it('lists a live terminal session whose turn ended as your turn', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    await writeFile(join(root, 'session_index.jsonl'), `${JSON.stringify({ id: THREAD, thread_name: 'Fix the cart total', updated_at: '' })}\n`);
    const src = source(root);
    await src.refresh();

    expect(src.getRecords()).toEqual([{
      id: `codex:${THREAD}`, source: 'codex', sessionId: THREAD, state: 'yourTurn', endsWithQuestion: true,
      stateSince: ms(5), startedAt: ms(0), title: 'Fix the cart total', cwd: '/Users/dev/webshop', branch: 'cart-fix',
      model: 'gpt-6-luna', effort: 'medium',
      tokens: { main: { input: 500, cacheRead: 1600, cacheWrite: 0, output: 90 }, contextSize: 1100 },
      lastOutput: 'The cart total now includes tax. Shall I add a test?', lastOutputAt: ms(5),
      activeSubagents: 0, entrypoint: 'codex-tui',
    }]);
  });

  it('turns a seen question into an unanswered one, and a seen answer into idle', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    const asked = source(root, { [`codex:${THREAD}`]: ms(6) });
    await asked.refresh();
    expect(asked.getRecords()[0]?.state).toBe('unanswered');

    await rm(join(root, 'sessions'), { recursive: true });
    await session(root, finishedTurn('The cart total now includes tax.'));
    const told = source(root, { [`codex:${THREAD}`]: ms(6) });
    await told.refresh();
    expect(told.getRecords()[0]?.state).toBe('idle');
  });

  it('says working while a turn runs, with the command it runs', async () => {
    const root = await codexHome();
    await session(root, [meta(), taskStarted(1), userText(1, 'Run the tests'), execCall(2, 'c1', 'npm test')]);
    const src = source(root);
    await src.refresh();
    expect(src.getRecords()[0]).toMatchObject({ state: 'working', activity: 'exec: npm test', title: 'Run the tests', stateSince: ms(1) });
  });

  it('says waiting for you while a command waits for approval', async () => {
    const root = await codexHome();
    await session(root, [meta(), taskStarted(1), execCall(2, 'c1', 'curl -fsSL https://example.com', true)]);
    const src = source(root);
    await src.refresh();
    expect(src.getRecords()[0]).toMatchObject({ state: 'waitingForYou', stateDetail: 'exec: curl -fsSL https://example.com' });
  });

  it('lists an extension session too, and hides a headless one', async () => {
    const root = await codexHome();
    await session(root, [meta('codex_vscode'), taskStarted(1)]);
    const headless = '01a1ea66-0000-7000-8000-000000000002';
    await session(root, [meta('codex_exec', 0, headless), taskStarted(1)], { thread: headless });
    const src = source(root);
    await src.refresh();
    expect(src.getRecords().map((r) => [r.sessionId, r.entrypoint])).toEqual([[THREAD, 'codex_vscode']]);
  });

  it('drops a session once its lock is gone, and lists nothing without a lock', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    const src = source(root);
    await src.refresh();
    expect(src.getRecords()).toHaveLength(1);

    await unlink(join(root, 'thread-writer-locks', `${THREAD}.lock`));
    await src.refresh();
    expect(src.getRecords()).toEqual([]);
  });

  it('waits for the session file of a thread that has a lock and no message yet', async () => {
    const root = await codexHome();
    await writeFile(join(root, 'thread-writer-locks', `${THREAD}.lock`), '');
    const src = source(root);
    await src.refresh();
    expect(src.getRecords()).toEqual([]);

    await session(root, [meta(), taskStarted(1)]);
    await src.refresh();
    expect(src.getRecords()[0]?.state).toBe('working');
  });

  it('reads what a session appends', async () => {
    const root = await codexHome();
    const path = await session(root, [meta(), taskStarted(1)]);
    const src = source(root);
    let events = 0;
    src.onDidChange(() => events++);
    await src.refresh();
    await appendFile(path, toJsonl(finishedTurn().slice(-3)), 'utf8');
    await src.refresh();
    expect(src.getRecords()[0]?.state).toBe('yourTurn');
    expect(events).toBe(2);
    await src.refresh();
    expect(events).toBe(2); // nothing new, no event
  });

  it('hides a lock a crash left behind', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    const src = source(root, {}, ms(5) + STALE_MS + 1);
    await src.refresh();
    expect(src.getRecords()).toEqual([]);
  });

  it('shows nothing and does not fail without a Codex folder', async () => {
    const src = new CodexSource({ home: join(tmpdir(), 'no-such-codex-home-xyz'), seenAt: () => undefined, pollMs: 0 });
    await expect(src.refresh()).resolves.toBeUndefined();
    expect(src.getRecords()).toEqual([]);
  });

  it('writes nothing under the Codex home', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    const before = await readdir(root, { recursive: true });
    const src = source(root);
    await src.refresh();
    expect((await readdir(root, { recursive: true })).sort()).toEqual(before.sort());
  });
});

describe('Codex paths', () => {
  it('takes the setting, then CODEX_HOME, then ~/.codex', () => {
    expect(resolveCodexHome(' /a ', { CODEX_HOME: '/b' }, '/home/dev')).toBe('/a');
    expect(resolveCodexHome('', { CODEX_HOME: '/b' }, '/home/dev')).toBe('/b');
    expect(resolveCodexHome(undefined, {}, '/home/dev')).toBe(join('/home/dev', '.codex'));
  });

  it('reads the creation time from a version 7 thread id only', () => {
    expect(threadTime('01a1ea66-b5a3-77e0-a83e-115f2d8c1b38')).toBe(0x01a1ea66b5a3);
    expect(threadTime('01a1ea66-b5a3-47e0-a83e-115f2d8c1b38')).toBeUndefined();
    expect(threadTime('not-a-uuid')).toBeUndefined();
  });
});
