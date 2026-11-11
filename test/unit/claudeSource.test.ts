import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ClaudeCodeSource, type ClaudeSourceOptions } from '../../src/sources/claude/claudeSource';
import {
  aiTitle, assistantText, assistantToolUse, makeClaudeHome, toolResult, userPrompt, type FakeSession,
} from '../helpers/claudeHome';

/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Subagent staleness compares against real file times, so the fixed clock is this run's start. */
const NOW = Date.now();
const PROJECT = 'C--work-webshop';

const sources: ClaudeCodeSource[] = [];
afterEach(() => {
  for (const s of sources.splice(0)) s.dispose();
  vi.useRealTimers();
});

async function home(sessions: FakeSession[]): Promise<string> {
  const made = await makeClaudeHome(sessions);
  onTestFinished(made.cleanup);
  return made.home;
}

function source(claudeHome: string, options: Partial<ClaudeSourceOptions> = {}): ClaudeCodeSource {
  const s = new ClaudeCodeSource({
    home: claudeHome, seenAt: () => undefined, isAlive: () => true, now: () => NOW, pollMs: 0, ...options,
  });
  sources.push(s);
  return s;
}

/** A session with one prompt and the given assistant entries. */
const session = (n: number, fields: Partial<FakeSession>, entries: object[] | null = []): FakeSession => ({
  pid: 4100 + n, sessionId: id(n), name: `webshop-${String(n).padStart(2, '0')}`,
  statusUpdatedAt: at(100),
  transcript: entries === null ? null : [userPrompt('Fix the cart total.', at(1)), ...entries],
  ...fields,
});

const bashTool = (at2: number): object => assistantToolUse('m1', 't1', 'Bash', { command: 'npm run test' }, at2);
const endTurn = (s: number): object => assistantText('m1', 'The cart total is fixed.', at(s));
const subagent = (background: boolean): NonNullable<FakeSession['subagents']>[number] => ({
  id: 'a1', finished: false, background, entries: [assistantText('s1', 'Reviewing the cart.', at(3))],
});

describe('ClaudeCodeSource', () => {
  it.each<[string, FakeSession, number | undefined, string]>([
    ['working', session(1, { status: 'busy' }, [bashTool(at(2))]), undefined, 'working'],
    ['background subagents', session(2, { status: 'busy', subagents: [subagent(true)] }, [endTurn(2)]), undefined, 'waitingOnSubagents'],
    ['blocked in a subagent', session(3, { status: 'busy', subagents: [subagent(false)] },
      [assistantToolUse('m1', 't1', 'Agent', { description: 'Review the cart' }, at(2))]), undefined, 'waitingOnSubagents'],
    ['background shell', session(4, { status: 'busy' }, [endTurn(2)]), undefined, 'waitingOnBackground'],
    ['permission dialog', session(5, { status: 'waiting', waitingFor: 'input needed' }, [bashTool(at(2))]), undefined, 'waitingForYou'],
    ['finished, unseen', session(6, { status: 'idle' }, [endTurn(500)]), undefined, 'yourTurn'],
    ['finished, seen', session(7, { status: 'idle' }, [endTurn(500)]), at(600), 'idle'],
  ])('%s', async (_name, fake, seen, expected) => {
    const s = source(await home([fake]), { seenAt: () => seen });

    await s.refresh();

    expect(s.getRecords()[0]?.state).toBe(expected);
  });

  it('fills the card fields', async () => {
    const tokens = { input: 10, output: 20, cacheRead: 300, cacheWrite: 40 };
    const fake = session(1, { status: 'busy', startedAt: at(0), subagents: [subagent(true)] }, [
      aiTitle(id(1), 'Fix the cart total'),
      assistantText('m1', 'Let me look at the tests.', at(2), { branch: 'feature/cart', model: 'claude-opus-4-1', effort: 'high', usage: tokens }),
      assistantToolUse('m2', 't1', 'TodoWrite', { todos: [
        { content: 'Write the test', status: 'completed' },
        { content: 'Fix the total', status: 'in_progress' },
        { content: 'Run the suite', status: 'pending' },
      ] }, at(3), { branch: 'feature/cart', model: 'claude-opus-4-1', usage: tokens }),
      toolResult('t1', at(4)),
      assistantToolUse('m3', 't2', 'Bash', { command: 'npm run test' }, at(5), { branch: 'feature/cart', model: 'claude-opus-4-1', usage: tokens }),
    ]);
    const s = source(await home([fake]));

    await s.refresh();

    expect(s.getRecords()).toEqual([{
      id: `claude-code:${id(1)}`, source: 'claude-code', sessionId: id(1),
      state: 'working', endsWithQuestion: false, stateSince: at(100), startedAt: at(0),
      title: 'Fix the cart total', peerName: 'webshop-01', cwd: String.raw`C:\work\webshop`,
      branch: 'feature/cart', model: 'claude-opus-4-1', effort: 'high',
      tokens: {
        main: { input: 30, output: 60, cacheRead: 900, cacheWrite: 120 },
        subagents: { input: 3, output: 10, cacheRead: 0, cacheWrite: 0 },
        contextSize: 350,
      },
      lastOutput: 'Let me look at the tests.', lastOutputAt: at(2),
      activity: 'Bash: npm run test',
      progress: {
        done: 1, total: 3, current: 'Fix the total',
        items: [
          { label: 'Write the test', status: 'done' },
          { label: 'Fix the total', status: 'inProgress' },
          { label: 'Run the suite', status: 'pending' },
        ],
      },
      activeSubagents: 1, entrypoint: 'claude-vscode',
    }]);
  });

  it('describes what a waiting session waits for', async () => {
    const s = source(await home([session(1, { status: 'waiting', waitingFor: 'input needed' }, [bashTool(at(2))])]));

    await s.refresh();

    expect(s.getRecords()[0]).toMatchObject({ state: 'waitingForYou', stateDetail: 'input needed · Bash: npm run test' });
  });

  it('describes a waiting session without a pending tool by what it waits for alone', async () => {
    const s = source(await home([session(1, { status: 'waiting', waitingFor: 'input needed' }, [endTurn(2)])]));

    await s.refresh();

    expect(s.getRecords()[0]?.stateDetail).toBe('input needed');
  });

  it('lists a session without a transcript under its peer name', async () => {
    const s = source(await home([session(8, { status: 'busy' }, null)]));

    await s.refresh();

    const record = s.getRecords()[0];
    expect(record).toMatchObject({ title: 'webshop-08', peerName: 'webshop-08', state: 'working', activeSubagents: 0 });
    expect(record?.tokens).toBeUndefined();
    expect(record?.lastOutput).toBeUndefined();
  });

  it('titles a session with neither transcript nor peer name by the start of its id', async () => {
    const s = source(await home([session(9, { name: undefined }, null)]));

    await s.refresh();

    expect(s.getRecords()[0]?.title).toBe('00000000');
  });

  it('returns nothing when the Claude home does not exist', async () => {
    const s = source(join(tmpdir(), `rollcall-missing-${process.pid}-${Date.now()}`));
    const listener = vi.fn();
    s.onDidChange(listener);

    await s.start();
    await s.refresh();

    expect(s.getRecords()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies only when something changed', async () => {
    let clock = NOW;
    const claudeHome = await home([session(1, { status: 'idle', subagents: [subagent(true)] }, [endTurn(2)])]);
    const s = source(claudeHome, { now: () => (clock += 1000) });
    const listener = vi.fn();
    s.onDidChange(listener);

    await s.refresh();
    await s.refresh();

    expect(listener).toHaveBeenCalledTimes(1);

    await appendFile(join(claudeHome, 'projects', PROJECT, `${id(1)}.jsonl`),
      JSON.stringify(assistantText('m9', 'Anything else?', at(9))) + '\n', 'utf8');
    await s.refresh();

    expect(listener).toHaveBeenCalledTimes(2);
    expect(s.getRecords()[0]).toMatchObject({ lastOutput: 'Anything else?', lastOutputAt: at(9), endsWithQuestion: true });
  });

  it('stops notifying a listener that was disposed', async () => {
    const claudeHome = await home([]);
    const s = source(claudeHome);
    const listener = vi.fn();
    s.onDidChange(listener).dispose();
    await writeRegistry(claudeHome, 4101, id(1));

    await s.refresh();

    expect(s.getRecords()).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('drops a session whose process exited', async () => {
    let alive = true;
    const s = source(await home([session(1, { status: 'idle' }, [endTurn(2)])]), { isAlive: () => alive });
    const listener = vi.fn();
    s.onDidChange(listener);
    await s.refresh();
    expect(s.getRecords()).toHaveLength(1);

    alive = false;
    await s.refresh();

    expect(s.getRecords()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('takes the working folder from the registry, else from the transcript', async () => {
    const claudeHome = await home([
      session(1, { cwd: String.raw`C:\work\webshop\api` }, [endTurn(2)]),
      session(2, {}, [endTurn(2)]),
    ]);
    const registryFile = join(claudeHome, 'sessions', '4102.json');
    const registry = JSON.parse(await readFile(registryFile, 'utf8')) as Record<string, unknown>;
    delete registry.cwd;
    await writeFile(registryFile, JSON.stringify(registry), 'utf8');
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords().map((r) => r.cwd)).toEqual([String.raw`C:\work\webshop\api`, String.raw`C:\work\webshop`]);
  });

  it('flags a last output that ends with a question in every state', async () => {
    const question = assistantText('m1', 'Shall I also update the docs?', at(2));
    const s = source(await home([
      session(1, { status: 'busy' }, [question, bashTool(at(3))]),
      session(2, { status: 'idle' }, [question]),
      session(3, { status: 'idle' }, [endTurn(2)]),
    ]));

    await s.refresh();

    expect(s.getRecords().map((r) => [r.state, r.endsWithQuestion])).toEqual([
      ['working', true], ['yourTurn', true], ['yourTurn', false],
    ]);
  });

  it('dates a finished turn from the last assistant message when that is later than the status change', async () => {
    const s = source(await home([
      session(1, { status: 'idle', statusUpdatedAt: at(100) }, [endTurn(500)]),
      session(2, { status: 'idle', statusUpdatedAt: at(900) }, [endTurn(500)]),
      session(3, { status: 'busy', statusUpdatedAt: at(100) }, [bashTool(at(500))]),
    ]));

    await s.refresh();

    expect(s.getRecords().map((r) => r.stateSince)).toEqual([at(500), at(900), at(100)]);
  });

  it('finds a transcript that appears after the registry file', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, null)]);
    const s = source(claudeHome);
    await s.refresh();
    expect(s.getRecords()[0]?.title).toBe('webshop-01');

    await writeFile(join(claudeHome, 'projects', PROJECT, `${id(1)}.jsonl`),
      [aiTitle(id(1), 'Fix the cart total'), endTurn(2)].map((e) => JSON.stringify(e) + '\n').join(''), 'utf8');
    await s.refresh();

    expect(s.getRecords()[0]).toMatchObject({ title: 'Fix the cart total', lastOutput: 'The cart total is fixed.' });
  });

  it('finds a transcript in a project folder that is not named after the working folder', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, null)]);
    await mkdir(join(claudeHome, 'projects', 'C--work-webshop-renamed'), { recursive: true });
    await writeFile(join(claudeHome, 'projects', 'C--work-webshop-renamed', `${id(1)}.jsonl`),
      JSON.stringify(aiTitle(id(1), 'Fix the cart total')) + '\n', 'utf8');
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords()[0]?.title).toBe('Fix the cart total');
  });

  it('never looks a transcript up by a session id that is not a plain id', async () => {
    const claudeHome = await home([]);
    await writeRegistry(claudeHome, 4101, '../escape');
    // `projects/<folder>/../escape.jsonl` would name this file.
    await mkdir(join(claudeHome, 'projects', PROJECT), { recursive: true });
    await writeFile(join(claudeHome, 'projects', 'escape.jsonl'), JSON.stringify(aiTitle('x', 'Outside')) + '\n', 'utf8');
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords()).toMatchObject([{ sessionId: '../escape', title: 'webshop-01' }]);
  });

  it('lists a session id held by two processes once, by its latest status', async () => {
    const claudeHome = await home([]);
    await writeRegistry(claudeHome, 4101, id(1), { status: 'busy', statusUpdatedAt: at(100) });
    await writeRegistry(claudeHome, 4102, id(1), { status: 'waiting', statusUpdatedAt: at(200) });
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords()).toMatchObject([{ id: `claude-code:${id(1)}`, state: 'waitingForYou' }]);
  });

  it('degrades only the session that failed and never rejects', async () => {
    const s = source(await home([
      session(1, { status: 'busy' }, [aiTitle(id(1), 'Fix the cart total'), bashTool(at(2))]),
      session(2, { status: 'waiting', waitingFor: 'input needed' }, [aiTitle(id(2), 'Add a coupon field'), bashTool(at(2))]),
    ]), {
      seenAt: (recordId) => {
        if (recordId === `claude-code:${id(2)}`) throw new Error('storage unavailable');
        return undefined;
      },
    });

    await expect(s.refresh()).resolves.toBeUndefined();

    const [ok, failed] = s.getRecords();
    expect(ok).toMatchObject({ title: 'Fix the cart total', state: 'working', activity: 'Bash: npm run test' });
    expect(failed).toMatchObject({ title: 'webshop-02', state: 'waitingForYou', stateDetail: 'input needed', stateSince: at(100) });
    expect(failed?.tokens).toBeUndefined();
  });

  it('keeps the last records when the registry cannot be read', async () => {
    let fail = false;
    const s = source(await home([session(1, { status: 'idle' }, [endTurn(2)])]), {
      isAlive: () => {
        if (fail) throw new Error('process table unavailable');
        return true;
      },
    });
    await s.refresh();

    fail = true;

    await expect(s.refresh()).resolves.toBeUndefined();
    expect(s.getRecords()).toHaveLength(1);
  });

  it('shares a refresh that is already running and reads once more after it', async () => {
    const seenAt = vi.fn((): number | undefined => undefined);
    const s = source(await home([session(1, { status: 'idle' }, [endTurn(500)])]), { seenAt });

    const first = s.refresh();
    const second = s.refresh();
    const third = s.refresh();
    await third;

    expect(second).toBe(first);
    expect(third).toBe(first);
    // One pass for the first call, one follow-up for the two calls made while it ran.
    expect(seenAt).toHaveBeenCalledTimes(2);
  });

  it('does nothing once disposed', async () => {
    const claudeHome = await home([]);
    const s = source(claudeHome);
    const listener = vi.fn();
    s.onDidChange(listener);
    s.dispose();
    await writeRegistry(claudeHome, 4101, id(1));

    await s.refresh();
    await s.start();

    expect(s.getRecords()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('refreshes by itself after start and releases its timer and folder watch on dispose', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const watches = (): number => process.getActiveResourcesInfo().filter((r) => r === 'FSEventWrap').length;
    const before = watches();
    const claudeHome = await home([session(1, {}, [endTurn(2)])]);
    const s = source(claudeHome, { pollMs: 1000 });

    await s.start();

    expect(s.getRecords()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    expect(watches()).toBe(before + 1);

    await writeRegistry(claudeHome, 4102, id(2));
    vi.advanceTimersByTime(1000);
    await vi.waitFor(() => expect(s.getRecords()).toHaveLength(2));

    s.dispose();

    expect(vi.getTimerCount()).toBe(0);
    await vi.waitFor(() => expect(watches()).toBe(before));
  });
});

/** A registry file written by hand, for shapes `makeClaudeHome` does not produce. */
async function writeRegistry(claudeHome: string, pid: number, sessionId: string, fields: Record<string, unknown> = {}): Promise<void> {
  await writeFile(join(claudeHome, 'sessions', `${pid}.json`), JSON.stringify({
    pid, sessionId, cwd: String.raw`C:\work\webshop`, kind: 'interactive', name: 'webshop-01',
    status: 'idle', statusUpdatedAt: at(100), ...fields,
  }), 'utf8');
}
