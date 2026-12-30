import { appendFile, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexSource, STALE_MS } from '../../src/sources/codex/codexSource';
import { dayFolder, resolveCodexHome, threadTime } from '../../src/sources/codex/paths';
import {
  childMeta, execCall, finishedTurn, meta, ms, taskComplete, taskStarted, THREAD, toJsonl, turnAborted, userText,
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

type Remembered = { sessionId: string; startedAt?: number; lastLiveAt: number }[];

function source(root: string, seen: Record<string, number> = {}, now = ms(60), closed?: () => Remembered): CodexSource {
  return new CodexSource({ home: root, seenAt: (id) => seen[id], now: () => now, pollMs: 0, closed });
}

/** A turn that runs a command and never ends: what a window that went down mid-turn leaves. */
const cutOff = (): object[] => [meta('codex_vscode'), taskStarted(1), userText(1, 'Run the tests'), execCall(2, 'c1', 'npm test')];
const remembered = (lastLiveAt = ms(30)): (() => Remembered) => () => [{ sessionId: THREAD, startedAt: ms(0), lastLiveAt }];

describe('CodexSource', () => {
  it('lists a live terminal session whose turn ended as your turn', async () => {
    const root = await codexHome();
    await session(root, finishedTurn());
    await writeFile(join(root, 'session_index.jsonl'), `${JSON.stringify({ id: THREAD, thread_name: 'Fix the cart total', updated_at: '' })}\n`);
    const src = source(root);
    await src.refresh();

    expect(src.getRecords()).toEqual([{
      id: `codex:${THREAD}`, source: 'codex', sessionId: THREAD, state: 'yourTurn', endsWithQuestion: true,
      stateSince: ms(5), startedAt: ms(0), title: 'Fix the cart total', cwd: '/Users/dev/webshop', latestCwd: '/Users/dev/webshop', branch: 'cart-fix',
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

  it('lists the user\'s thread only, and counts on it the agents it started that still work', async () => {
    const root = await codexHome();
    const [agent, nested, done, review, nestedReview] = [2, 3, 4, 5, 6].map((n) => `01a1ea66-0000-7000-8000-00000000000${n}`) as [string, string, string, string, string];
    await session(root, [meta('codex_vscode'), taskStarted(1), userText(1, 'Check the prices')]);
    // An agent's file goes on with a copy of its parent's lines.
    await session(root, [childMeta(agent, THREAD), meta('codex_vscode'), taskStarted(1), userText(1, 'Check the prices'), taskStarted(2)], { thread: agent });
    // An agent of an agent counts on the thread the user started.
    await session(root, [childMeta(nested, agent), taskStarted(3)], { thread: nested });
    await session(root, [childMeta(done, THREAD), taskStarted(2), taskComplete(4, 'Prices checked.')], { thread: done });
    // The review of a command is Codex's own work, not an agent.
    await session(root, [childMeta(review, THREAD, 'guardian'), taskStarted(2)], { thread: review });
    await session(root, [childMeta(nestedReview, agent, 'guardian'), taskStarted(3)], { thread: nestedReview });
    const src = source(root);
    await src.refresh();
    expect(src.getRecords().map((r) => [r.sessionId, r.state, r.activeSubagents])).toEqual([[THREAD, 'working', 2]]);
  });

  it('counts no agent on a thread whose turn has ended, and leaves its state alone', async () => {
    const root = await codexHome();
    const agent = '01a1ea66-0000-7000-8000-000000000002';
    await session(root, finishedTurn());
    await session(root, [childMeta(agent, THREAD), taskStarted(2)], { thread: agent });
    const src = source(root);
    await src.refresh();
    expect(src.getRecords().map((r) => [r.sessionId, r.state, r.activeSubagents])).toEqual([[THREAD, 'yourTurn', 0]]);
  });

  it('does not bring back a thread of Codex\'s own as interrupted', async () => {
    const root = await codexHome();
    const agent = '01a1ea66-0000-7000-8000-000000000002';
    await session(root, [childMeta(agent, THREAD), taskStarted(2)], { thread: agent, lock: false });
    const src = source(root, {}, ms(60), () => [{ sessionId: agent, startedAt: ms(0), lastLiveAt: ms(30) }]);
    await src.refresh();
    expect(src.getRecords()).toEqual([]);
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

  it('brings back a remembered thread whose turn was cut off as an interrupted closed card', async () => {
    const root = await codexHome();
    await session(root, cutOff(), { lock: false });
    const src = source(root, {}, ms(60), remembered());
    await src.refresh();
    const [record] = src.getRecords();
    expect(record).toMatchObject({ id: `codex:${THREAD}`, state: 'closed', interrupted: true, stateSince: ms(30), title: 'Run the tests', entrypoint: 'codex_vscode' });
    expect(record?.activity).toBeUndefined();
  });

  it('gives no card to a remembered thread whose turn had ended or that the user stopped', async () => {
    const root = await codexHome();
    await session(root, finishedTurn(), { lock: false });
    const finished = source(root, {}, ms(60), remembered());
    await finished.refresh();
    expect(finished.getRecords()).toEqual([]);

    await rm(join(root, 'sessions'), { recursive: true });
    await session(root, [meta(), taskStarted(1), userText(1, 'Run the tests'), turnAborted(3)], { lock: false });
    const stopped = source(root, {}, ms(60), remembered());
    await stopped.refresh();
    expect(stopped.getRecords()).toEqual([]);
  });

  it('lists a remembered thread that is live again as live, once', async () => {
    const root = await codexHome();
    await session(root, cutOff());
    const src = source(root, {}, ms(60), remembered());
    await src.refresh();
    expect(src.getRecords()).toHaveLength(1);
    expect(src.getRecords()[0]).toMatchObject({ state: 'working' });
    expect(src.getRecords()[0]?.interrupted).toBeUndefined();
  });

  it('lists a cut-off thread older than a live one would be, and reads on when the remembered list cannot be read', async () => {
    const root = await codexHome();
    await session(root, cutOff(), { lock: false });
    const old = source(root, {}, ms(2) + STALE_MS + 1, remembered());
    await old.refresh();
    expect(old.getRecords()[0]?.interrupted).toBe(true);

    const broken = source(root, {}, ms(60), () => { throw new Error('storage'); });
    await expect(broken.refresh()).resolves.toBeUndefined();
    expect(broken.getRecords()).toEqual([]);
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
