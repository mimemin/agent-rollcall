import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { ClaudeCodeSource, type ClaudeSourceOptions } from '../../src/sources/claude/claudeSource';
import { TranscriptReader, type TranscriptSummary } from '../../src/sources/claude/transcript';
import {
  AGENT_DONE_NOTE, AGENT_STILL_WORKING_NOTE, agentResumed, agentStopped,
  aiTitle, assistantText, assistantToolUse, backgroundEnded, backgroundStarted, makeClaudeHome, toolResult, userPrompt, userStopped, worktreeState,
  type FakeSession,
} from '../helpers/claudeHome';
import { failNext, restoreFs } from '../helpers/failingFs';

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
  vi.restoreAllMocks();
  restoreFs();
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

/** `count` assistant entries with a few hundred characters each: large enough to take a real read. */
const many = (count: number, last: object): object[] => [
  ...Array.from({ length: count }, (_, n) => assistantText(`m${n}`, `Step ${n}: ${'reading the cart code '.repeat(20)}`, at(2))),
  last,
];

const originalRefresh = TranscriptReader.prototype.refresh;
/** The path a reader reads; private, so read structurally. */
const pathOf = (reader: TranscriptReader): string => (reader as unknown as { path: string }).path;

/** Wraps every transcript read. */
function instrumentReads(): {
  paths: string[]; readers: Set<TranscriptReader>; events: string[]; maxInFlight(): number;
} {
  const paths: string[] = [];
  /** `start:<path>` and `end:<path>`, in the order they happened. */
  const events: string[] = [];
  const readers = new Set<TranscriptReader>();
  let inFlight = 0;
  let max = 0;
  vi.spyOn(TranscriptReader.prototype, 'refresh').mockImplementation(function (this: TranscriptReader): Promise<TranscriptSummary> {
    const path = pathOf(this);
    paths.push(path);
    events.push(`start:${path}`);
    readers.add(this);
    max = Math.max(max, ++inFlight);
    return originalRefresh.call(this).finally(() => {
      inFlight--;
      events.push(`end:${path}`);
    });
  });
  return { paths, readers, events, maxInFlight: () => max };
}

/** The number `n` of the session whose main transcript `path` is (`id(n)` ends in it). */
const sessionNumber = (path: string): number => Number(/(\d{12})\.jsonl$/.exec(path)?.[1]);

/**
 * Holds every main transcript read until the test releases it, so the test alone decides which
 * read finishes first. `starts` lists the sessions whose read has begun, in order; `untilStarts(k)`
 * resolves once `k` reads have begun.
 */
function gateReads(): { starts: number[]; untilStarts(count: number): Promise<void>; release(n: number): void } {
  const starts: number[] = [];
  const gates = new Map<number, { opened: Promise<void>; open(): void }>();
  let waiters: { count: number; resolve(): void }[] = [];
  const gate = (n: number): { opened: Promise<void>; open(): void } => {
    let g = gates.get(n);
    if (g === undefined) {
      let open = (): void => undefined;
      const opened = new Promise<void>((resolve) => { open = resolve; });
      g = { opened, open };
      gates.set(n, g);
    }
    return g;
  };
  vi.spyOn(TranscriptReader.prototype, 'refresh').mockImplementation(function (this: TranscriptReader): Promise<TranscriptSummary> {
    const n = sessionNumber(pathOf(this));
    starts.push(n);
    waiters = waiters.filter((w) => {
      if (starts.length < w.count) return true;
      w.resolve();
      return false;
    });
    return gate(n).opened.then(() => originalRefresh.call(this));
  });
  // A failed assertion must not leave a pass waiting on a read that is never released.
  onTestFinished(() => {
    for (const g of gates.values()) g.open();
  });
  return {
    starts,
    untilStarts: (count) => (starts.length >= count ? Promise.resolve() : new Promise((resolve) => { waiters.push({ count, resolve }); })),
    release: (n) => gate(n).open(),
  };
}

/** Resolves with the first published records for which `test` holds. */
function publishedWhere(s: ClaudeCodeSource, test: (records: SessionRecord[]) => boolean): Promise<SessionRecord[]> {
  return new Promise((resolve) => {
    const subscription = s.onDidChange(() => {
      const records = s.getRecords();
      if (!test(records)) return;
      subscription.dispose();
      resolve(records);
    });
  });
}

async function tempCacheFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-cache-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'token-cache.json');
}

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

  describe('shapes it does not know', () => {
    it('reports none for files it knows', async () => {
      const s = source(await home([session(1, {}, [endTurn(2)])]));
      await s.refresh();
      expect(s.formatNotes()).toBeUndefined();
    });

    it('collects the kinds from every session and the registry, each once, with the newest version seen', async () => {
      const claudeHome = await home([
        session(1, {}, [agentStopped(id(1), 'a1', 'A note this build has never seen.', at(2)), endTurn(3)]),
        session(2, {}, [agentStopped(id(2), 'a1', 'Another unknown note.', at(2)), endTurn(3)]),
      ]);
      const registryFile = join(claudeHome, 'sessions', '4102.json');
      const registry = JSON.parse(await readFile(registryFile, 'utf8')) as Record<string, unknown>;
      await writeFile(registryFile, JSON.stringify({ ...registry, status: 'pondering', version: '2.1.400' }), 'utf8');
      const s = source(claudeHome);

      await s.refresh();

      expect(s.formatNotes()?.version).toBe('2.1.400');
      expect([...(s.formatNotes()?.unknown ?? [])].sort()).toEqual(['agent-note', 'registry-status']);
    });

    it('tells its listeners when a note appears, though the records did not change', async () => {
      const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
      const s = source(claudeHome, { seenAt: () => at(900) });
      await s.refresh();
      const listener = vi.fn();
      s.onDidChange(listener);
      const registryFile = join(claudeHome, 'sessions', '4101.json');
      const registry = JSON.parse(await readFile(registryFile, 'utf8')) as Record<string, unknown>;
      await writeFile(registryFile, JSON.stringify({ ...registry, status: 'pondering' }), 'utf8');

      await s.refresh();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(s.formatNotes()?.unknown).toEqual(['registry-status']);
    });
  });

  describe('stopping the wait for background work', () => {
    const command = (toolId: string, label: string, s: number): object[] => [
      assistantToolUse(`m${toolId}`, toolId, 'Bash', { command: 'npm start', description: label, run_in_background: true }, at(s)),
      backgroundStarted(toolId, at(s + 1), `b${toolId}`),
    ];
    const server = session(1, { status: 'idle', startedAt: at(0) }, [...command('t1', 'Serve the shop', 10), endTurn(20)]);
    const stoppedAgent = { ...subagent(true), finished: true };
    const recordOf = async (fake: FakeSession, aside?: number, seen: number | undefined = at(900)): Promise<SessionRecord | undefined> => {
      const s = source(await home([fake]), { seenAt: () => seen, waitsAsideAt: () => aside });
      await s.refresh();
      return s.getRecords()[0];
    };

    it('says what the session waits on, and that the wait can be stopped', async () => {
      expect(await recordOf(server)).toMatchObject({
        state: 'waitingOnBackground', canStopWaiting: true, waits: [{ label: 'Serve the shop', since: at(11) }],
      });
    });

    it('no longer waits on a command set aside, which still shows as running', async () => {
      const record = await recordOf(server, at(30));
      expect(record).toMatchObject({ state: 'idle', jobs: [{ status: 'running', label: 'Serve the shop' }] });
      expect(record?.canStopWaiting).toBeUndefined();
      expect(record?.waits).toBeUndefined();
    });

    it('gives the turn back when the last message was not seen yet', async () => {
      expect((await recordOf(server, at(30), at(5)))?.state).toBe('yourTurn');
    });

    it('stays set aside across later turns, and waits again for a command started after it', async () => {
      const later = session(1, { status: 'idle', startedAt: at(0) }, [...command('t1', 'Serve the shop', 10), endTurn(20), endTurn(40)]);
      expect((await recordOf(later, at(30)))?.state).toBe('idle');
      const another = session(1, { status: 'idle', startedAt: at(0) }, [...command('t1', 'Serve the shop', 10), ...command('t2', 'Watch the tests', 40), endTurn(50)]);
      expect(await recordOf(another, at(30))).toMatchObject({ state: 'waitingOnBackground', waits: [{ label: 'Watch the tests', since: at(41) }] });
    });

    it('stops waiting on a subagent that holds work of its own, until it reports again', async () => {
      const entries = [endTurn(20), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(21))];
      const fake = session(1, { status: 'idle', startedAt: at(0), subagents: [stoppedAgent] }, entries);
      expect(await recordOf(fake)).toMatchObject({ state: 'waitingOnSubagents', canStopWaiting: true, waits: [{ since: at(21) }] });
      expect(await recordOf(fake, at(30))).toMatchObject({ state: 'idle', activeSubagents: 0 });
      expect((await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [stoppedAgent] },
        [...entries, agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(40))]), at(30)))?.state).toBe('waitingOnSubagents');
    });

    it('offers nothing for a subagent that is writing, or a session that is busy', async () => {
      const writing = await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [{ ...subagent(true), finished: false }] }, [endTurn(20)]));
      expect(writing).toMatchObject({ state: 'waitingOnSubagents' });
      expect(writing?.canStopWaiting).toBeUndefined();
      const busy = await recordOf(session(1, { status: 'busy', startedAt: at(0) }, [...command('t1', 'Serve the shop', 10), endTurn(20)]));
      expect(busy?.state).toBe('waitingOnBackground');
      expect(busy?.canStopWaiting).toBeUndefined();
    });

    it('is not touched by a question set aside', async () => {
      const s = source(await home([server]), { seenAt: () => at(900), dismissedAt: () => at(30) });
      await s.refresh();
      expect(s.getRecords()[0]?.state).toBe('waitingOnBackground');
    });
  });

  describe('a subagent that has stopped but is not done', () => {
    const stoppedAgent = { ...subagent(true), finished: true };
    const running = { ...subagent(true), finished: false };
    const recordOf = async (fake: FakeSession): Promise<SessionRecord | undefined> => {
      const s = source(await home([fake]), { seenAt: () => at(900) });
      await s.refresh();
      return s.getRecords()[0];
    };

    it('keeps an idle session waiting while work the subagent started runs on', async () => {
      const record = await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [stoppedAgent] },
        [endTurn(500), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(501))]));
      expect(record).toMatchObject({ state: 'waitingOnSubagents', activeSubagents: 1 });
    });

    it('keeps an idle session waiting while a subagent it sent a message works', async () => {
      const record = await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [stoppedAgent] }, [
        assistantToolUse('m0', 's1', 'SendMessage', { to: 'a1', message: 'Go on.' }, at(490)), agentResumed('s1', 'a1', at(491)), endTurn(500),
      ]));
      expect(record).toMatchObject({ state: 'waitingOnSubagents', activeSubagents: 1 });
    });

    it('lets the session go idle once the subagent has nothing left', async () => {
      const record = await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [stoppedAgent] }, [
        endTurn(500), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(501)), agentStopped(id(1), 'a1', AGENT_DONE_NOTE, at(600)),
      ]));
      expect(record).toMatchObject({ state: 'idle', activeSubagents: 0 });
    });

    it('counts a subagent once when its file also says it runs', async () => {
      const record = await recordOf(session(1, { status: 'idle', startedAt: at(0), subagents: [running] },
        [endTurn(500), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(501))]));
      expect(record?.activeSubagents).toBe(1);
    });

    it('counts it while the session is busy with an ended turn too', async () => {
      const record = await recordOf(session(1, { status: 'busy', startedAt: at(0), subagents: [stoppedAgent] },
        [endTurn(500), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(501))]));
      expect(record).toMatchObject({ state: 'waitingOnSubagents', activeSubagents: 1 });
    });

    it('drops one from before the session process started: nothing will report its end', async () => {
      const record = await recordOf(session(1, { status: 'idle', startedAt: at(550), subagents: [stoppedAgent] },
        [endTurn(500), agentStopped(id(1), 'a1', AGENT_STILL_WORKING_NOTE, at(501))]));
      expect(record).toMatchObject({ state: 'idle', activeSubagents: 0 });
    });
  });

  it('does not let an unfinished foreground subagent of an idle session hide its turn', async () => {
    const s = source(await home([
      session(1, { status: 'idle', subagents: [subagent(false)] }, [endTurn(500)]),
      session(2, { status: 'idle', subagents: [subagent(true), { ...subagent(false), id: 'a2' }] }, [endTurn(500)]),
      session(3, { status: 'busy', subagents: [subagent(true), { ...subagent(false), id: 'a2' }] }, [endTurn(500)]),
    ]));

    await s.refresh();

    // The count on the card is the one behind the state shown: background only while not busy.
    expect(s.getRecords().map((r) => [r.state, r.activeSubagents])).toEqual([
      ['yourTurn', 0], ['waitingOnSubagents', 1], ['waitingOnSubagents', 2],
    ]);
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
    await s.whenSettled();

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
    await s.whenSettled();
    expect(listener).toHaveBeenCalled();
    listener.mockClear();

    await s.refresh();
    await s.whenSettled();

    expect(listener).not.toHaveBeenCalled();

    await appendFile(join(claudeHome, 'projects', PROJECT, `${id(1)}.jsonl`),
      JSON.stringify(assistantText('m9', 'Anything else?', at(9))) + '\n', 'utf8');
    await s.refresh();

    expect(listener).toHaveBeenCalledTimes(1);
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
    listener.mockClear();

    alive = false;
    await s.refresh();

    expect(s.getRecords()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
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

  it('carries the folder a session was started in while it works in a git worktree', async () => {
    const worktree = String.raw`C:\work\webshop-fix-cart`;
    const claudeHome = await home([
      session(1, { cwd: worktree }, [worktreeState(id(1), worktree), endTurn(2)]),
      session(2, {}, [endTurn(2)]),
    ]);
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords().map((r) => [r.cwd, r.originCwd])).toEqual([
      [worktree, String.raw`C:\work\webshop`],
      [String.raw`C:\work\webshop`, undefined],
    ]);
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

  it('keeps a seen question in view, dated from when it was asked, until the user sets it aside', async () => {
    const question = assistantText('m1', 'Shall I also update the docs?', at(500));
    const aside: { at?: number } = {};
    const s = source(await home([
      session(1, { status: 'idle' }, [question]),
      session(2, { status: 'idle' }, [endTurn(500)]),
    ]), {
      seenAt: () => at(600),
      dismissedAt: (recordId) => (recordId === `claude-code:${id(1)}` ? aside.at : undefined),
    });

    await s.refresh();
    expect(s.getRecords().map((r) => [r.state, r.stateSince])).toEqual([['unanswered', at(500)], ['idle', at(500)]]);

    aside.at = at(700);
    await s.refresh();
    expect(s.getRecords().map((r) => r.state)).toEqual(['idle', 'idle']);
  });

  it('counts a set-aside mark that cannot be read as none', async () => {
    const s = source(await home([session(1, { status: 'idle' }, [assistantText('m1', 'Shall I also update the docs?', at(500))])]), {
      seenAt: () => at(600),
      dismissedAt: () => { throw new Error('storage unavailable'); },
    });

    await expect(s.refresh()).resolves.toBeUndefined();

    expect(s.getRecords()[0]).toMatchObject({ state: 'unanswered', lastOutput: 'Shall I also update the docs?' });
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

  it('skips a registry entry whose session id is not a plain id, so no transcript is looked up by it', async () => {
    const claudeHome = await home([]);
    await writeRegistry(claudeHome, 4101, '../escape');
    // `projects/<folder>/../escape.jsonl` would name this file.
    await mkdir(join(claudeHome, 'projects', PROJECT), { recursive: true });
    await writeFile(join(claudeHome, 'projects', 'escape.jsonl'), JSON.stringify(aiTitle('x', 'Outside')) + '\n', 'utf8');
    const reads = instrumentReads();
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords()).toEqual([]);
    expect(reads.paths).toEqual([]);
  });

  it('lists a session id held by two processes once, by its latest status', async () => {
    const claudeHome = await home([]);
    await writeRegistry(claudeHome, 4101, id(1), { status: 'busy', statusUpdatedAt: at(100) });
    await writeRegistry(claudeHome, 4102, id(1), { status: 'waiting', statusUpdatedAt: at(200) });
    const s = source(claudeHome);

    await s.refresh();

    expect(s.getRecords()).toMatchObject([{ id: `claude-code:${id(1)}`, state: 'waitingForYou' }]);
  });

  it('keeps the transcript data when seenAt throws', async () => {
    const s = source(await home([
      session(1, { status: 'busy' }, [aiTitle(id(1), 'Fix the cart total'), bashTool(at(2))]),
      session(2, { status: 'idle' }, [aiTitle(id(2), 'Add a coupon field'), endTurn(500)]),
    ]), {
      seenAt: (recordId) => {
        if (recordId === `claude-code:${id(2)}`) throw new Error('storage unavailable');
        return at(600);
      },
    });

    await expect(s.refresh()).resolves.toBeUndefined();

    const [ok, unseen] = s.getRecords();
    expect(ok).toMatchObject({ title: 'Fix the cart total', state: 'working', activity: 'Bash: npm run test' });
    // The seen mark is unknown, so the finished turn counts as never seen.
    expect(unseen).toMatchObject({
      title: 'Add a coupon field', state: 'yourTurn', lastOutput: 'The cart total is fixed.', stateSince: at(500),
    });
    expect(unseen?.tokens?.main).toBeDefined();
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

  /** Idle, busy and waiting, in registry (pid) order: session `n` is record `n - 1`. */
  const prioritySessions = (): FakeSession[] => [
    session(1, { status: 'idle', statusUpdatedAt: at(300) }, many(300, endTurn(400))),
    session(2, { status: 'busy', statusUpdatedAt: at(200) }, many(300, bashTool(at(400)))),
    session(3, { status: 'waiting', waitingFor: 'input needed', statusUpdatedAt: at(100) }, many(300, bashTool(at(400)))),
  ];
  const loadingOf = (records: SessionRecord[]): boolean[] => records.map((r) => r.loading === true);

  it('lists every card at once, loads the idle session after the waiting and busy ones and marks unread ones as loading', async () => {
    const s = source(await home(prioritySessions()));
    const reads = instrumentReads();
    const snapshots: SessionRecord[][] = [];
    s.onDidChange(() => snapshots.push(s.getRecords()));

    await s.refresh();

    // Waiting and busy take the two lanes; the idle read starts only when one of them has finished.
    expect(reads.paths.map(sessionNumber)).toEqual([3, 2, 1]);
    expect(reads.events.findIndex((e) => e === `start:${reads.paths[2]}`))
      .toBeGreaterThan(reads.events.findIndex((e) => e.startsWith('end:')));
    // Every card is listed before any transcript has been read, from the registry alone.
    expect(snapshots[0]).toMatchObject([
      { state: 'idle', loading: true, title: 'webshop-01' },
      { state: 'working', loading: true },
      { state: 'waitingForYou', stateDetail: 'input needed', loading: true },
    ]);
    expect(snapshots[0]?.every((r) => r.tokens === undefined)).toBe(true);
    // Which of the two first reads finishes first is up to the disk; the idle one is never among them.
    const firstLoaded = snapshots.find((records) => records.some((r) => r.loading !== true));
    expect(firstLoaded).toHaveLength(3);
    expect(firstLoaded?.[0]?.loading).toBe(true);
    expect(loadingOf(s.getRecords())).toEqual([false, false, false]);
    expect(s.getRecords().map((r) => r.state)).toEqual(['yourTurn', 'working', 'waitingForYou']);
    expect(s.getRecords()[2]).toMatchObject({ stateDetail: 'input needed · Bash: npm run test', tokens: { main: { output: 3000 } } });
  });

  it.each<[string, [number, number]]>([
    ['the waiting one', [3, 2]],
    ['the busy one', [2, 3]],
  ])('publishes each first read as it finishes and holds the idle one back: %s finishes first', async (_name, [firstDone, secondDone]) => {
    const s = source(await home(prioritySessions()));
    const reads = gateReads();
    const loadedNow = (n: number): Promise<SessionRecord[]> =>
      publishedWhere(s, (records) => records[n - 1]?.loading !== true);

    const pass = s.refresh();
    await reads.untilStarts(2);

    // Both lanes go to the higher-priority sessions; the idle read waits for one of them to free.
    expect(reads.starts).toEqual([3, 2]);
    const first = loadedNow(firstDone);
    reads.release(firstDone);
    // Only the released session is loaded; the other is still being read, the idle one not yet.
    expect(loadingOf(await first)).toEqual([1, 2, 3].map((n) => n !== firstDone));
    await reads.untilStarts(3);
    expect(reads.starts).toEqual([3, 2, 1]);
    const second = loadedNow(secondDone);
    reads.release(secondDone);
    expect(loadingOf(await second)).toEqual([true, false, false]);
    reads.release(1);
    await pass;
    expect(loadingOf(s.getRecords())).toEqual([false, false, false]);
  });

  it('reads at most two transcripts at a time', async () => {
    const s = source(await home([1, 2, 3, 4, 5].map((n) => session(n, { status: 'idle' }, many(100, endTurn(400))))));
    const reads = instrumentReads();

    await s.refresh();

    expect(reads.paths).toHaveLength(5);
    expect(reads.maxInFlight()).toBe(2);
    expect(s.getRecords().every((r) => r.loading !== true && r.tokens !== undefined)).toBe(true);
  });

  it('adds the subagent total after the main total, then caches it', async () => {
    const usage = { input: 10, output: 5, cacheRead: 100, cacheWrite: 2 };
    const claudeHome = await home([session(1, { status: 'busy', subagents: [
      { id: 'done1', finished: true, background: false, entries: [assistantText('s1', 'Reviewed.', at(3), { usage })] },
      { id: 'run1', finished: false, background: true, entries: [assistantText('s2', 'Scanning.', at(4), { usage })] },
    ] }, [bashTool(at(2))])]);
    const cacheFile = await tempCacheFile();
    const first = source(claudeHome, { cacheFile });

    await first.refresh();
    const before = first.getRecords()[0]?.tokens;
    await first.whenSettled();
    const after = first.getRecords()[0]?.tokens;
    first.dispose();

    const reads = instrumentReads();
    const second = source(claudeHome, { cacheFile });
    await second.refresh();
    await second.whenSettled();

    expect(before?.main).toEqual({ input: 3, output: 10, cacheRead: 0, cacheWrite: 0 });
    expect(before?.subagents).toBeUndefined();
    expect(after?.subagents).toEqual({ input: 20, output: 10, cacheRead: 200, cacheWrite: 4 });
    expect(second.getRecords()[0]?.tokens?.subagents).toEqual(after?.subagents);
    expect(reads.paths.some((p) => p.endsWith('agent-run1.jsonl'))).toBe(true);
    expect(reads.paths.some((p) => p.endsWith('agent-done1.jsonl'))).toBe(false);
  });

  it('stops counting after the current file on dispose and writes what it counted', async () => {
    const finished = (n: number): NonNullable<FakeSession['subagents']>[number] => ({
      id: `done${n}`, finished: true, background: false, entries: [assistantText(`s${n}`, 'Reviewed.', at(3))],
    });
    const claudeHome = await home([session(1, { status: 'busy', subagents: [1, 2, 3, 4].map(finished) }, [bashTool(at(2))])]);
    const cacheFile = await tempCacheFile();
    const s = source(claudeHome, { cacheFile });
    const opened: string[] = [];
    vi.spyOn(TranscriptReader.prototype, 'refresh').mockImplementation(function (this: TranscriptReader): Promise<TranscriptSummary> {
      const path = pathOf(this);
      if (path.includes('agent-done')) {
        opened.push(path);
        if (opened.length === 3) s.dispose();
      }
      return originalRefresh.call(this);
    });

    await s.refresh();
    await s.whenSettled();

    expect(opened).toHaveLength(3);
    // The first count was written at once, the second waited for the 10-second slot and was written on dispose.
    const stored = JSON.parse(await readFile(cacheFile, 'utf8')) as { entries: Record<string, unknown> };
    expect(Object.keys(stored.entries)).toHaveLength(2);
  });

  it('does not call a stale foreground subagent blocking once the main session works again', async () => {
    const s = source(await home([session(1, { status: 'busy', subagents: [subagent(false)] }, [
      assistantToolUse('m1', 't1', 'Agent', { description: 'Review the cart' }, at(2)),
      toolResult('t1', at(3)),
      assistantToolUse('m2', 't2', 'Bash', { command: 'npm run test' }, at(4)),
    ])]));

    await s.refresh();

    expect(s.getRecords()[0]).toMatchObject({ state: 'working', activeSubagents: 1 });
  });

  it('keeps a card loading until its first read reaches the end', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [aiTitle(id(1), 'Fix the cart total'), endTurn(500)])]);
    const transcript = join(claudeHome, 'projects', PROJECT, `${id(1)}.jsonl`);
    const s = source(claudeHome);
    failNext('open', `${id(1)}.jsonl`);

    await s.refresh();
    const locked = s.getRecords()[0];
    await s.refresh();
    const read = s.getRecords()[0];
    await appendFile(transcript, JSON.stringify(assistantText('m9', 'Anything else?', at(900))) + '\n', 'utf8');
    failNext('open', `${id(1)}.jsonl`);
    await s.refresh();
    const lockedAgain = s.getRecords()[0];

    expect(locked).toMatchObject({ loading: true, title: 'webshop-01', state: 'idle' });
    expect(locked?.tokens).toBeUndefined();
    expect(read?.loading).toBeUndefined();
    expect(read).toMatchObject({ title: 'Fix the cart total', state: 'yourTurn', tokens: { main: { output: 10 } } });
    // A later read that fails keeps the last full one and does not turn the marker back on.
    expect(lockedAgain).toEqual(read);
  });

  it('counts subagent tokens only after the first pass has read every main transcript', async () => {
    const finished = (n: number): NonNullable<FakeSession['subagents']> => [
      { id: `done${n}`, finished: true, background: false, entries: [assistantText(`s${n}`, 'Reviewed.', at(3))] },
    ];
    const s = source(await home([1, 2, 3].map((n) => session(n, { status: 'busy', subagents: finished(n) }, many(100, bashTool(at(400)))))));
    const reads = instrumentReads();

    await s.refresh();
    await s.whenSettled();

    const isAgent = (event: string): boolean => event.includes('agent-done');
    const lastMainEnd = reads.events.findLastIndex((e) => e.startsWith('end:') && !isAgent(e));
    const firstAgentStart = reads.events.findIndex((e) => e.startsWith('start:') && isAgent(e));
    expect(reads.events.filter(isAgent)).toHaveLength(6);
    expect(firstAgentStart).toBeGreaterThan(lastMainEnd);
  });

  it('drops a session on the third registry read in a row without it, not on the second', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
    const registryFile = join(claudeHome, 'sessions', '4101.json');
    const s = source(claudeHome);
    const reads = instrumentReads();
    const missingFor = async (passes: number): Promise<void> => {
      await rename(registryFile, `${registryFile}.away`);
      for (let n = 0; n < passes; n++) await s.refresh();
      await rename(`${registryFile}.away`, registryFile);
      await s.refresh();
    };
    await s.refresh();

    await missingFor(2);
    const afterTwo = reads.readers.size;
    await missingFor(3);

    expect(afterTwo).toBe(1);
    expect(reads.readers.size).toBe(2);
  });

  it('keeps a reader across one missing registry read', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
    const registryFile = join(claudeHome, 'sessions', '4101.json');
    const s = source(claudeHome);
    const reads = instrumentReads();
    await s.refresh();

    const before = s.getRecords();

    await rename(registryFile, `${registryFile}.away`);
    await s.refresh();
    const whileMissing = s.getRecords();
    await rename(`${registryFile}.away`, registryFile);
    await s.refresh();

    expect(before).toHaveLength(1);
    expect(whileMissing).toEqual(before);
    expect(s.getRecords()).toEqual(before);
    expect(reads.readers.size).toBe(1);
  });

  it('keeps the card of a registry file caught mid-write, without telling the listeners', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)]), session(2, { status: 'busy' }, [bashTool(at(2))])]);
    const registryFile = join(claudeHome, 'sessions', '4101.json');
    const whole = await readFile(registryFile, 'utf8');
    const s = source(claudeHome);
    await s.refresh();
    const before = s.getRecords();
    const listener = vi.fn();
    s.onDidChange(listener);

    await writeFile(registryFile, whole.slice(0, 20), 'utf8');
    await s.refresh();
    const halfWritten = s.getRecords();

    expect(before.map((r) => r.sessionId)).toEqual([id(1), id(2)]);
    expect(halfWritten).toEqual(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('drops a kept card on the third registry read in a row without it', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
    const registryFile = join(claudeHome, 'sessions', '4101.json');
    const s = source(claudeHome);
    await s.refresh();
    await writeFile(registryFile, '{"pid":41', 'utf8');

    const counts: number[] = [];
    for (let n = 0; n < 3; n++) {
      await s.refresh();
      counts.push(s.getRecords().length);
    }

    expect(counts).toEqual([1, 1, 0]);
  });

  it('drops the card of an unreadable registry file at once when its process is gone', async () => {
    let alive = true;
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
    const s = source(claudeHome, { isAlive: () => alive });
    await s.refresh();
    await writeFile(join(claudeHome, 'sessions', '4101.json'), '{"pid":41', 'utf8');

    alive = false;
    await s.refresh();

    expect(s.getRecords()).toEqual([]);
  });

  it('does not keep the card of a session whose process now lists another session', async () => {
    const claudeHome = await home([session(1, { status: 'idle' }, [endTurn(2)])]);
    const s = source(claudeHome);
    await s.refresh();

    await writeRegistry(claudeHome, 4101, id(2));
    await s.refresh();

    expect(s.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
  });

  it('looks for a transcript outside the working-folder project at most every 30 seconds', async () => {
    let clock = NOW;
    const claudeHome = await home([session(1, { status: 'idle' }, null)]);
    const s = source(claudeHome, { now: () => clock });
    await s.refresh();
    await mkdir(join(claudeHome, 'projects', 'C--work-webshop-renamed'), { recursive: true });
    await writeFile(join(claudeHome, 'projects', 'C--work-webshop-renamed', `${id(1)}.jsonl`),
      JSON.stringify(aiTitle(id(1), 'Fix the cart total')) + '\n', 'utf8');

    clock = NOW + 1000;
    await s.refresh();
    const soon = s.getRecords()[0]?.title;
    clock = NOW + 31_000;
    await s.refresh();

    expect(soon).toBe('webshop-01');
    expect(s.getRecords()[0]?.title).toBe('Fix the cart total');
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

describe('closed sessions', () => {
  /** The process of session 1 is gone; every other one runs. */
  const firstIsGone = (pid: number): boolean => pid !== 4101;
  const remembered = (n: number) => ({ sessionId: id(n), startedAt: at(0), lastLiveAt: at(50) });

  it('shows a remembered session without a process as closed, from its transcript', async () => {
    const h = await home([
      session(1, { status: 'idle', startedAt: at(0) }, [aiTitle(id(1), 'Fix the cart total'), endTurn(5)]),
      session(2, { status: 'busy' }, [bashTool(at(4))]),
    ]);
    const s = source(h, { isAlive: firstIsGone, closed: () => [remembered(1)] });

    await s.refresh();

    const closed = s.getRecords().find((r) => r.sessionId === id(1));
    expect(closed).toMatchObject({
      state: 'closed', title: 'Fix the cart total', lastOutput: 'The cart total is fixed.',
      stateSince: at(50), startedAt: at(0), entrypoint: 'claude-vscode', activeSubagents: 0,
    });
    expect(closed?.cwd).toContain('webshop');
    expect(closed?.loading).toBeUndefined();
    expect(closed?.stateDetail).toBeUndefined();
    expect(s.getRecords().find((r) => r.sessionId === id(2))?.state).toBe('working');
  });

  it('says a closed session was cut off when its turn was still open, and not when it ended or the user stopped it', async () => {
    const h = await home([
      session(1, { status: 'busy' }, [bashTool(at(4))]),
      session(2, { status: 'idle' }, [endTurn(5)]),
      session(3, { status: 'busy' }, [bashTool(at(4)), userStopped(at(5), true)]),
      session(4, { status: 'busy' }, [bashTool(at(4))]),
    ]);
    const s = source(h, { isAlive: (pid) => pid === 4104, closed: () => [remembered(1), remembered(2), remembered(3)] });

    await s.refresh();

    const byId = (n: number) => s.getRecords().find((r) => r.sessionId === id(n));
    expect(byId(1)).toMatchObject({ state: 'closed', interrupted: true });
    expect(byId(2)?.interrupted).toBeUndefined();
    expect(byId(3)?.interrupted).toBeUndefined();
    expect(byId(4)).toMatchObject({ state: 'working' });
    expect(byId(4)?.interrupted).toBeUndefined();
  });

  it('lists a remembered session as live once its process runs', async () => {
    const h = await home([session(1, { status: 'busy' }, [bashTool(at(4))])]);
    const s = source(h, { closed: () => [remembered(1)] });

    await s.refresh();

    expect(s.getRecords().map((r) => r.state)).toEqual(['working']);
  });

  it('turns a closed card into a live one when the session starts again', async () => {
    const h = await home([session(1, { status: 'busy' }, [bashTool(at(4))])]);
    let running = false;
    const s = source(h, { isAlive: () => running, closed: () => (running ? [] : [remembered(1)]) });

    await s.refresh();
    expect(s.getRecords().map((r) => r.state)).toEqual(['closed']);

    running = true;
    await s.refresh();
    expect(s.getRecords().map((r) => r.state)).toEqual(['working']);
  });

  it('leaves out a remembered session whose transcript is gone', async () => {
    const h = await home([session(1, { status: 'idle' }, null), session(2, { status: 'busy' }, [bashTool(at(4))])]);
    const s = source(h, { isAlive: firstIsGone, closed: () => [remembered(1)] });

    await s.refresh();

    expect(s.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
  });

  it('removes the closed card at once when the session is no longer remembered', async () => {
    const h = await home([session(1, { status: 'idle' }, [endTurn(5)]), session(2, { status: 'busy' }, [bashTool(at(4))])]);
    let list = [remembered(1)];
    const s = source(h, { isAlive: firstIsGone, closed: () => list });
    await s.refresh();
    expect(s.getRecords().map((r) => r.sessionId).sort()).toEqual([id(1), id(2)]);

    list = [];
    await s.refresh();

    expect(s.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
  });

  it('counts no subagent on a closed card', async () => {
    const h = await home([session(1, { status: 'busy', subagents: [subagent(true)] }, [bashTool(at(4))])]);
    const s = source(h, { isAlive: () => false, closed: () => [remembered(1)] });

    await s.refresh();

    expect(s.getRecords()[0]).toMatchObject({ state: 'closed', activeSubagents: 0 });
    expect(s.getRecords()[0]?.activity).toBeUndefined();
  });

  it('ignores a closed list that throws or names something that is not a session id', async () => {
    const h = await home([session(1, { status: 'idle' }, [endTurn(5)]), session(2, { status: 'busy' }, [bashTool(at(4))])]);
    const throwing = source(h, { isAlive: firstIsGone, closed: () => { throw new Error('no storage'); } });
    const bad = source(h, { isAlive: firstIsGone, closed: () => [{ sessionId: '../sessions/4101', lastLiveAt: at(50) }] });

    await Promise.all([throwing.refresh(), bad.refresh()]);

    expect(throwing.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
    expect(bad.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
  });
});

describe('closed sessions, review findings', () => {
  const firstIsGone = (pid: number): boolean => pid !== 4101;
  const remembered = (n: number) => ({ sessionId: id(n), startedAt: at(0), lastLiveAt: at(50) });

  it('does not publish a closed card that was dismissed while the pass ran', async () => {
    const h = await home([session(1, { status: 'idle' }, [endTurn(5)]), session(2, { status: 'busy' }, [bashTool(at(4))])]);
    let asked = 0;
    // Remembered when the pass starts, dismissed by the time it publishes.
    const s = source(h, { isAlive: firstIsGone, closed: () => (asked++ === 0 ? [remembered(1)] : []) });

    await s.refresh();

    expect(s.getRecords().map((r) => r.sessionId)).toEqual([id(2)]);
  });

  it('reads the sessions that run before the closed ones', async () => {
    const h = await home([
      session(1, { status: 'idle' }, many(40, endTurn(5))),
      session(2, { status: 'idle', statusUpdatedAt: at(10) }, many(40, endTurn(5))),
    ]);
    const reads = instrumentReads();
    const s = source(h, { isAlive: firstIsGone, closed: () => [{ ...remembered(1), lastLiveAt: at(9999) }] });

    await s.refresh();

    const order = reads.events.filter((e) => e.startsWith('start:')).map((e) => (e.includes(id(2)) ? 'live' : 'closed'));
    expect(order[0]).toBe('live');
  });
});

describe('background commands', () => {
  const build = (n: number, s: number, description = 'Build the shop'): object[] => [
    assistantToolUse(`mb${n}`, `t${n}`, 'Bash', { command: 'npm run build', description, run_in_background: true }, at(s)),
    backgroundStarted(`t${n}`, at(s + 1), `b${n}`),
  ];

  it('shows them on the record, and keeps a seen session with one still running on a card', async () => {
    const h = await home([session(1, { status: 'idle', startedAt: at(0) }, [
      ...build(1, 2), ...build(2, 4, 'Run the tests'), backgroundEnded(id(1), 't2', 'failed', at(8)), endTurn(9),
    ])]);
    const s = source(h, { seenAt: () => at(500) });

    await s.refresh();
    await s.whenSettled();

    const [record] = s.getRecords();
    expect(record?.state).toBe('waitingOnBackground');
    expect(record?.jobs).toEqual([
      { status: 'running', label: 'Build the shop', startedAt: at(3) },
      { status: 'failed', label: 'Run the tests', startedAt: at(5), endedAt: at(8) },
    ]);
  });

  it('leaves the record without the field when the session ran none', async () => {
    const s = source(await home([session(1, { status: 'idle' }, [endTurn(5)])]));

    await s.refresh();
    await s.whenSettled();

    expect(s.getRecords()[0]).not.toHaveProperty('jobs');
  });

  it('drops a command that an earlier process of the session left running: it will never report back', async () => {
    const h = await home([session(1, { status: 'idle', startedAt: at(60) }, [
      ...build(1, 2), ...build(2, 4, 'Run the tests'), backgroundEnded(id(1), 't2', 'completed', at(8)), endTurn(9),
    ])]);
    const s = source(h, { seenAt: () => at(500) });

    await s.refresh();
    await s.whenSettled();

    const [record] = s.getRecords();
    expect(record?.state).toBe('idle');
    expect(record?.jobs).toEqual([{ status: 'done', label: 'Run the tests', startedAt: at(5), endedAt: at(8) }]);
  });

  it('shows none on a closed session', async () => {
    let running = true;
    const h = await home([session(1, { status: 'idle', startedAt: at(0) }, [...build(1, 2), endTurn(9)])]);
    const s = source(h, {
      isAlive: () => running,
      closed: () => (running ? [] : [{ sessionId: id(1), startedAt: at(0), lastLiveAt: at(50) }]),
    });
    await s.refresh();
    await s.whenSettled();
    expect(s.getRecords()[0]?.jobs).toHaveLength(1);

    running = false;
    await s.refresh();
    await s.whenSettled();

    const [record] = s.getRecords();
    expect(record?.state).toBe('closed');
    expect(record).not.toHaveProperty('jobs');
  });
});
