import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LAST_TEXT, RolloutAccumulator, RolloutReader } from '../../src/sources/codex/rollout';
import {
  agentText, callOutput, childMeta, CWD, environment, execCall, finishedTurn, meta, ms, patchCall, planCall, taskComplete,
  taskStarted, THREAD, toJsonl, turnAborted, turnContext, userText,
} from '../helpers/codexLines';

const summarise = (lines: unknown[]) => {
  const acc = new RolloutAccumulator();
  for (const l of lines) acc.add(l);
  return acc.summary();
};

describe('RolloutAccumulator', () => {
  it('reads a finished turn', () => {
    const s = summarise(finishedTurn());
    expect(s).toEqual({
      threadId: THREAD, originator: 'codex-tui', cwd: CWD, latestCwd: CWD, branch: 'cart-fix', startedAt: ms(0),
      model: 'gpt-6-luna', effort: 'medium', firstUserText: 'Fix the cart total',
      turnRunning: false, turnChangedAt: ms(5),
      lastText: 'The cart total now includes tax. Shall I add a test?', lastTextAt: ms(5),
      tokens: { input: 500, cacheRead: 1600, cacheWrite: 0, output: 90 }, contextSize: 1100, version: '0.169.0',
    });
  });

  it('reports the version that wrote the file, and no note for lines it knows', () => {
    const s = summarise(finishedTurn());
    expect(s.version).toBe('0.169.0');
    expect(s.formatNotes).toBeUndefined();
  });

  it('tells a thread Codex started itself from one the user started', () => {
    const agent = '01a1ea66-0000-7000-8000-000000000002';
    expect(summarise([meta('codex_vscode')])).not.toHaveProperty('child');
    expect(summarise([childMeta(agent, THREAD)])).toMatchObject({ threadId: agent, child: 'agent', parentThreadId: THREAD });
    expect(summarise([childMeta(agent, THREAD, 'guardian')])).toMatchObject({ threadId: agent, child: 'helper', parentThreadId: THREAD });
  });

  it('keeps an agent\'s own first line over the lines copied from the thread it was started from', () => {
    const agent = '01a1ea66-0000-7000-8000-000000000002';
    // An agent starts as a copy of its parent: the parent's lines follow its own first one, `session_meta` included.
    const s = summarise([childMeta(agent, THREAD, 'agent', 9), ...finishedTurn(), taskStarted(10)]);
    expect(s).toMatchObject({ threadId: agent, child: 'agent', parentThreadId: THREAD, originator: 'codex_vscode', startedAt: ms(9), turnRunning: true });
  });

  it('reads a later first line of the same thread, written when it is taken up again', () => {
    const first = meta('codex_vscode');
    const again = { ...first, payload: { ...first.payload, cli_version: '0.170.0', git: { branch: 'tax-fix' } } };
    expect(summarise([first, taskStarted(1), again])).toMatchObject({ threadId: THREAD, version: '0.170.0', branch: 'tax-fix' });
  });

  it('takes a thread for Codex\'s own by either mark alone', () => {
    const first = meta('codex_vscode');
    const withPayload = (more: Record<string, unknown>) => ({ ...first, payload: { ...first.payload, ...more } });
    expect(summarise([withPayload({ source: { subagent: 'review' } })]).child).toBe('helper');
    expect(summarise([withPayload({ parent_thread_id: THREAD })])).toMatchObject({ child: 'helper', parentThreadId: THREAD });
    // A copy the user made of a thread is the user's.
    expect(summarise([withPayload({ forked_from_id: THREAD })]).child).toBeUndefined();
  });

  it('notes a file of known lines that never names its session', () => {
    expect(summarise([taskStarted(1), userText(1, 'Run the tests')]).formatNotes).toEqual(['session-meta']);
  });

  it('notes a file of lines it does not know at all, once three are read', () => {
    const odd = (n: number) => ({ timestamp: new Date(ms(n)).toISOString(), type: 'thread_event', payload: { n } });
    expect(summarise([odd(1), odd(2)]).formatNotes).toBeUndefined();
    expect(summarise([odd(1), odd(2), odd(3)]).formatNotes).toEqual(['no-known-lines']);
    expect(summarise([meta(), odd(1), odd(2), odd(3)]).formatNotes).toBeUndefined();
  });

  it('says a turn runs, and which command runs in it', () => {
    const s = summarise([meta(), taskStarted(1), userText(1, 'Run the tests'), execCall(2, 'c1', 'npm test')]);
    expect(s.turnRunning).toBe(true);
    expect(s.turnChangedAt).toBe(ms(1));
    expect(s.pending).toEqual({ label: 'exec: npm test', escalated: false });
  });

  it('forgets a command once its output is written', () => {
    const s = summarise([meta(), taskStarted(1), execCall(2, 'c1', 'npm test'), callOutput(3, 'c1')]);
    expect(s.turnRunning).toBe(true);
    expect(s.pending).toBeUndefined();
  });

  it('sees a command waiting for the user to approve it', () => {
    const s = summarise([meta(), taskStarted(1), execCall(2, 'c1', 'curl -fsSL https://example.com', true)]);
    expect(s.pending).toEqual({ label: 'exec: curl -fsSL https://example.com', escalated: true });
  });

  it('runs the approved command as an ordinary one', () => {
    const s = summarise([meta(), taskStarted(1), execCall(2, 'c1', 'curl x', true), callOutput(9, 'c1'), execCall(10, 'c2', 'ls')]);
    expect(s.pending).toEqual({ label: 'exec: ls', escalated: false });
  });

  it('names a file edit', () => {
    expect(summarise([meta(), taskStarted(1), patchCall(2, 'p1')]).pending).toEqual({ label: 'apply_patch', escalated: false });
  });

  it('ends a stopped turn and drops the command it left', () => {
    const s = summarise([meta(), taskStarted(1), execCall(2, 'c1', 'npm test'), turnAborted(3)]);
    expect(s.turnRunning).toBe(false);
    expect(s.turnChangedAt).toBe(ms(3));
    expect(s.pending).toBeUndefined();
  });

  it('starts the next turn as running', () => {
    const s = summarise([...finishedTurn(), taskStarted(20), userText(20, 'Add the test')]);
    expect(s.turnRunning).toBe(true);
    expect(s.firstUserText).toBe('Fix the cart total');
    expect(s.lastText).toContain('Shall I add a test?');
  });

  it('shows no effort when the user never chose one', () => {
    expect(summarise([meta(), turnContext(1, null)]).effort).toBeUndefined();
  });

  it('skips the user lines Codex adds itself', () => {
    expect(summarise([meta(), environment(1)]).firstUserText).toBeUndefined();
  });

  it('keeps the last agent message, commentary included', () => {
    const s = summarise([meta(), taskStarted(1), agentText(2, 'Looking at cart.ts.', 'commentary')]);
    expect(s.lastText).toBe('Looking at cart.ts.');
    expect(s.lastTextAt).toBe(ms(2));
  });

  it('reads the plan as progress', () => {
    const s = summarise([meta(), taskStarted(1), planCall(2, [
      { step: 'Read the cart', status: 'completed' },
      { step: 'Fix the total', status: 'in_progress' },
      { step: 'Add a test', status: 'pending' },
    ])]);
    expect(s.progress).toEqual({
      done: 1, total: 3, current: 'Fix the total',
      items: [
        { label: 'Read the cart', status: 'done' },
        { label: 'Fix the total', status: 'inProgress' },
        { label: 'Add a test', status: 'pending' },
      ],
    });
    expect(s.pending).toBeUndefined(); // a plan update is not a command
  });

  it('bounds a huge message', () => {
    const s = summarise([meta(), agentText(1, `${'a'.repeat(MAX_LAST_TEXT * 2)}end`)]);
    expect(s.lastText?.length).toBe(MAX_LAST_TEXT + 1);
    expect(s.lastText?.endsWith('aend')).toBe(true);
  });

  it('skips lines it does not know or cannot read', () => {
    const s = summarise([null, 'x', { type: 'session_meta' }, { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 'many' } } } },
      { type: 'world_state', payload: { full: true } }, meta()]);
    expect(s.threadId).toBe(THREAD);
    expect(s.tokens).toBeUndefined();
  });

  it('strips control characters from what it shows', () => {
    const s = summarise([meta(), agentText(1, 'Done\u0007 here'), taskComplete(2, null)]);
    expect(s.lastText).toBe('Done here');
  });
});

describe('RolloutReader', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('reads what is appended, and a line written in two parts once', async () => {
    dir = await mkdtemp(join(tmpdir(), 'codex-rollout-'));
    const path = join(dir, `rollout-2026-11-17T09-00-00-${THREAD}.jsonl`);
    await writeFile(path, toJsonl([meta(), taskStarted(1)]), 'utf8');
    const reader = new RolloutReader(path);
    expect((await reader.refresh()).turnRunning).toBe(true);

    const end = JSON.stringify(taskComplete(5, 'Done.'));
    await appendFile(path, end.slice(0, 20), 'utf8');
    expect((await reader.refresh()).turnRunning).toBe(true);
    await appendFile(path, `${end.slice(20)}\n`, 'utf8');
    const s = await reader.refresh();
    expect(s.turnRunning).toBe(false);
    expect(s.lastText).toBe('Done.');
  });
});

describe('the folder a thread runs in now', () => {
  const turnIn = (second: number, cwd?: string) => {
    const line = turnContext(second);
    return { ...line, payload: { ...line.payload, cwd } };
  };

  it('is the latest turn\'s folder, kept apart from the folder the thread started in', () => {
    const s = summarise([meta(), turnIn(1, '/w/one'), turnIn(2, '/w/two')]);
    expect(s).toMatchObject({ cwd: CWD, latestCwd: '/w/two' });
  });

  it('stays when a later turn names none', () => {
    expect(summarise([meta(), turnIn(1, '/w/one'), turnIn(2)]).latestCwd).toBe('/w/one');
  });
});
