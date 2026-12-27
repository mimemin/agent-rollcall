import { appendFile, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CopilotSource, QUIET_MS, STALE_MS } from '../../src/sources/copilot/copilotSource';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../src/sources/copilot/paths';
import {
  abort, CWD, finishedTurn, message, ms, permissionAsked, permissionDone, SESSION, sessionStart, shutdown, toJsonl, toolStart, turnStart, userMessage,
} from '../helpers/copilotLines';

const PID = 4242;
const RECORD_ID = `copilot:${SESSION}`;
let home: string | undefined;
afterEach(async () => {
  if (home !== undefined) await rm(home, { recursive: true, force: true });
  home = undefined;
});

interface Options { id?: string; client?: string | null; pid?: number | null; name?: string | null }

async function session(lines: object[] | null, { id = SESSION, client = TERMINAL_CLIENT, pid = PID, name = 'Fix the cart' }: Options = {}): Promise<string> {
  home ??= await mkdtemp(join(tmpdir(), 'copilot-home-'));
  const folder = join(home, 'session-state', id);
  await mkdir(folder, { recursive: true });
  if (lines !== null) await writeFile(join(folder, 'events.jsonl'), toJsonl(lines), 'utf8');
  if (client !== null) await writeFile(join(folder, 'workspace.yaml'), `id: ${id}\ncwd: ${CWD}\nclient_name: ${client}\nname: ${name}\n`, 'utf8');
  if (pid !== null) await writeFile(join(folder, `inuse.${pid}.lock`), String(pid));
  return folder;
}

type Remembered = { sessionId: string; startedAt?: number; lastLiveAt: number }[];

interface SourceOptions {
  alive?: number[]; seen?: Record<string, number>; unread?: (fresh: boolean) => readonly string[]; titles?: () => ReadonlyMap<string, string>;
  closed?: () => Remembered;
}

function source(now = ms(60), { alive = [PID], seen = {}, unread, titles, closed }: SourceOptions = {}): CopilotSource {
  if (home === undefined) throw new Error('no home');
  return new CopilotSource({ home, seenAt: (id) => seen[id], now: () => now, isAlive: (pid) => alive.includes(pid), pollMs: 0, unread, titles, closed });
}

/** This window had the session live until `lastLiveAt`, and its process is gone now. */
const gone = (lastLiveAt = ms(30)): SourceOptions => ({ alive: [], closed: () => [{ sessionId: SESSION, startedAt: ms(0), lastLiveAt }] });

/** A Chat view session that answered and was then shut down, its lock gone: what VS Code leaves of a chat the user walked away from. */
const ended = (): object[] => [...finishedTurn(), shutdown(15)];
const unreadIt = { unread: (): string[] => [SESSION] };

async function read(src: CopilotSource) {
  await src.refresh();
  return src.getRecords();
}

const open = (): object[] => [sessionStart(), userMessage(1, 'Fix it'), turnStart(1)];

describe('CopilotSource, a session the window took down', () => {
  it('brings back a remembered session whose turn was cut off as an interrupted closed card', async () => {
    await session([...open(), toolStart(2, 'c1')], { client: CHAT_CLIENT });
    const [record] = await read(source(ms(60), gone()));
    expect(record).toMatchObject({ id: RECORD_ID, state: 'closed', interrupted: true, stateSince: ms(30), title: 'Fix the cart', entrypoint: CHAT_CLIENT });
    expect(record?.activity).toBeUndefined();
  });

  it('counts a shutdown in the middle of a turn as a cut-off turn', async () => {
    await session([...open(), shutdown(9)]);
    expect((await read(source(ms(60), gone())))[0]).toMatchObject({ state: 'closed', interrupted: true });
  });

  it('gives no card to a remembered session that had finished, or that the user stopped', async () => {
    await session(ended(), { client: CHAT_CLIENT });
    expect(await read(source(ms(60), gone()))).toEqual([]);
    await session([...open(), abort(3)]);
    expect(await read(source(ms(60), gone()))).toEqual([]);
  });

  it('gives no card to a Chat view turn that had gone quiet long before the window went down', async () => {
    await session(open(), { client: CHAT_CLIENT });
    expect(await read(source(ms(1) + QUIET_MS + 5 * 60_000, gone(ms(1) + QUIET_MS + 60_000)))).toEqual([]);
  });

  it('lists a remembered session that a process holds again as live', async () => {
    await session(open());
    const records = await read(source(ms(60), { closed: gone().closed }));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ state: 'working' });
    expect(records[0]?.interrupted).toBeUndefined();
  });

  it('reads on when the remembered list cannot be read', async () => {
    await session(open());
    const records = await read(source(ms(60), { alive: [], closed: () => { throw new Error('storage'); } }));
    expect(records).toEqual([]);
  });
});

describe('CopilotSource', () => {
  it('lists a live terminal session whose turn ended as your turn', async () => {
    await session(finishedTurn());
    expect(await read(source())).toEqual([{
      id: RECORD_ID, source: 'copilot', sessionId: SESSION, state: 'yourTurn', endsWithQuestion: true, stateSince: ms(5), startedAt: ms(0),
      title: 'Fix the cart', cwd: CWD, branch: 'cart-fix', model: 'gpt-6-luna', effort: 'medium',
      tokens: { main: { input: 100, cacheRead: 800, cacheWrite: 100, output: 50 } },
      lastOutput: 'The total now includes tax. Shall I add a test?', lastOutputAt: ms(5), activeSubagents: 0, entrypoint: TERMINAL_CLIENT,
    }]);
  });

  it('takes the title VS Code shows for the session over the name its files keep, which is the first message', async () => {
    await session(finishedTurn(), { client: CHAT_CLIENT });
    const titles = (): ReadonlyMap<string, string> => new Map([[SESSION, 'Webshop cart review'], ['other-session', 'Not this one']]);
    expect((await read(source(ms(60), { titles })))[0]?.title).toBe('Webshop cart review');
  });

  it('keeps the name when VS Code has no title for the session or its record cannot be read', async () => {
    await session(finishedTurn());
    expect((await read(source(ms(60), { titles: () => new Map() })))[0]?.title).toBe('Fix the cart');
    expect((await read(source(ms(60), { titles: () => { throw new Error('unable to open'); } })))[0]?.title).toBe('Fix the cart');
  });

  it('cuts a long name or first message at its end, so that the title reads from its start', async () => {
    const long = 'Prepare a structure for the checkout service '.repeat(5).trim();
    await session(finishedTurn(), { name: long });
    const named = (await read(source()))[0]?.title;
    expect(named).toMatch(/^Prepare a structure for the checkout service .*…$/);
    await session([sessionStart(), userMessage(1, long), ...finishedTurn().slice(1)], { name: null });
    const asked = (await read(source()))[0]?.title;
    expect(asked).toMatch(/^Prepare a structure for the checkout service .*…$/);
  });

  it('reads the states of a session', async () => {
    await session([...open(), toolStart(2, 'c1')]);
    expect((await read(source()))[0]).toMatchObject({ state: 'working', activity: 'bash: Run the tests' });
    await session([...open(), permissionAsked(2, 'r1')]);
    expect((await read(source()))[0]).toMatchObject({ state: 'waitingForYou', stateDetail: 'shell: rm cart.tmp' });
    await session([...open(), toolStart(2, 'q1', 'ask_user', { message: 'Which cart?' })]);
    expect((await read(source()))[0]).toMatchObject({ state: 'waitingForYou', stateDetail: 'Which cart?' });
  });

  it('follows the seen mark', async () => {
    await session(finishedTurn());
    expect((await read(source(ms(60), { seen: { [RECORD_ID]: ms(6) } })))[0]?.state).toBe('unanswered');
    await session([...finishedTurn().slice(0, -2), message(5, 'Done.'), ...finishedTurn().slice(-1)]);
    expect((await read(source(ms(60), { seen: { [RECORD_ID]: ms(6) } })))[0]?.state).toBe('idle');
  });

  it('picks up what is appended', async () => {
    const folder = await session([...open(), permissionAsked(2, 'r1')]);
    const src = source();
    expect((await read(src))[0]?.state).toBe('waitingForYou');
    await appendFile(join(folder, 'events.jsonl'), toJsonl([permissionDone(3, 'r1')]));
    expect((await read(src))[0]?.state).toBe('working');
  });

  it.each([
    ['no lock', { pid: null }],
    ['no workspace file yet', { client: null }],
    ['another client', { client: 'some-other-client' }],
  ])('hides a session with %s', async (_name, options) => {
    await session(finishedTurn(), options);
    expect(await read(source())).toEqual([]);
  });

  it('hides a folder with a lock and no events, and shows it once it has them', async () => {
    await session(null);
    const src = source();
    expect(await read(src)).toEqual([]);
    await session(finishedTurn());
    expect(await read(src)).toHaveLength(1);
  });

  it('drops a terminal card with its lock, its process, or its shutdown', async () => {
    const folder = await session(finishedTurn());
    const src = source();
    expect(await read(src)).toHaveLength(1);
    await unlink(join(folder, `inuse.${PID}.lock`));
    expect(await read(src)).toEqual([]);
    await session(finishedTurn());
    expect(await read(source(ms(60), { alive: [] }))).toEqual([]);
    await session([...finishedTurn(), shutdown(6)]);
    expect(await read(source())).toEqual([]);
  });

  it('keeps a quiet terminal session: its process says it is alive', async () => {
    await session(open());
    expect((await read(source(ms(1) + STALE_MS * 2)))[0]?.state).toBe('working');
  });

  it('settles a quiet Chat view session to idle, and then drops it', async () => {
    await session(open(), { client: CHAT_CLIENT });
    expect((await read(source(ms(1) + QUIET_MS - 1)))[0]?.state).toBe('working');
    expect((await read(source(ms(1) + QUIET_MS)))[0]?.state).toBe('idle');
    expect(await read(source(ms(1) + STALE_MS))).toHaveLength(1);
    expect(await read(source(ms(1) + STALE_MS + 1))).toEqual([]);
  });

  it('keeps a Chat view session that ended with an answer VS Code still shows as unread', async () => {
    await session(ended(), { client: CHAT_CLIENT, pid: null });
    expect(await read(source())).toEqual([]);
    expect(await read(source(ms(60), unreadIt))).toMatchObject([{ id: RECORD_ID, state: 'yourTurn', stateSince: ms(5), entrypoint: CHAT_CLIENT }]);
  });

  it('keeps it too when the lock is still there, held by a process that is gone or one that outlives the session', async () => {
    await session(ended(), { client: CHAT_CLIENT });
    expect(await read(source(ms(60), { ...unreadIt, alive: [] }))).toHaveLength(1);
    expect(await read(source(ms(60), unreadIt))).toHaveLength(1);
    await session(finishedTurn(), { client: CHAT_CLIENT });
    expect(await read(source(ms(60), { ...unreadIt, alive: [] }))).toHaveLength(1);
  });

  it('lets an ended session go once VS Code shows it as read, and for good after twelve hours', async () => {
    await session(ended(), { client: CHAT_CLIENT, pid: null });
    let unread = [SESSION];
    const src = source(ms(60), { unread: () => unread });
    expect(await read(src)).toHaveLength(1);
    unread = [];
    expect(await read(src)).toEqual([]);
    expect(await read(source(ms(15) + STALE_MS, unreadIt))).toHaveLength(1);
    expect(await read(source(ms(15) + STALE_MS + 1, unreadIt))).toEqual([]);
  });

  it('does not keep an ended session that has no answer to read, or one of a terminal', async () => {
    await session([...open(), shutdown(3)], { client: CHAT_CLIENT, pid: null });
    expect(await read(source(ms(60), unreadIt))).toEqual([]);
    await session([...open(), permissionAsked(2, 'r1')], { client: CHAT_CLIENT, pid: null });
    expect(await read(source(ms(60), unreadIt))).toEqual([]);
    await session(ended(), { client: TERMINAL_CLIENT, pid: null });
    expect(await read(source(ms(60), unreadIt))).toEqual([]);
  });

  it('does not go on reading an unread session whose file has not changed for twelve hours', async () => {
    const folder = await session(ended(), { client: CHAT_CLIENT, pid: null });
    const now = ms(60);
    // The lines say a minute ago; the file says it was last written before the limit, and the file is what is asked first.
    const old = new Date(now - STALE_MS - 1000);
    await utimes(join(folder, 'events.jsonl'), old, old);
    expect(await read(source(now, unreadIt))).toEqual([]);
  });

  it('drops a Chat view session that is held but shut down, unless VS Code shows it as unread', async () => {
    await session(ended(), { client: CHAT_CLIENT });
    expect(await read(source())).toEqual([]);
    expect(await read(source(ms(60), { unread: () => ['another-session-1'] }))).toEqual([]);
  });

  it('says nothing about the client of a session that was shut down', async () => {
    await session(ended(), { client: 'some-other-client' });
    const src = source();
    expect(await read(src)).toEqual([]);
    expect(src.formatNotes()).toBeUndefined();
  });

  it('asks VS Code afresh on the pass a live session ends, so its card does not blink', async () => {
    const folder = await session(finishedTurn(), { client: CHAT_CLIENT });
    const asked: boolean[] = [];
    const src = source(ms(60), { unread: (fresh) => { asked.push(fresh); return [SESSION]; } });
    await read(src);
    await read(src);
    await unlink(join(folder, `inuse.${PID}.lock`));
    expect(await read(src)).toHaveLength(1);
    await read(src);
    expect(asked).toEqual([false, false, true, false]);
  });

  it('reads nothing outside the session folders for an id VS Code names, and survives a record that cannot be read', async () => {
    await session(ended(), { client: CHAT_CLIENT, pid: null });
    expect(await read(source(ms(60), { unread: () => ['..', 'no-such-session', SESSION] }))).toHaveLength(1);
    expect(await read(source(ms(60), { unread: () => { throw new Error('busy'); } }))).toEqual([]);
  });

  it('keeps a quiet Chat view session that runs a tool or waits', async () => {
    await session([...open(), toolStart(2, 'c1')], { client: CHAT_CLIENT });
    expect((await read(source(ms(2) + QUIET_MS)))[0]?.state).toBe('working');
    await session([...open(), permissionAsked(2, 'r1')], { client: CHAT_CLIENT });
    expect((await read(source(ms(2) + QUIET_MS)))[0]?.state).toBe('waitingForYou');
  });

  it('notes what it does not know, and the version', async () => {
    await session([sessionStart(), permissionDone(1, 'r1', 'new-kind')]);
    const src = source();
    await src.refresh();
    expect(src.formatNotes()).toEqual({ version: '1.0.114', unknown: ['permission-result'] });
  });

  it('leaves out the session of another program, which is no unknown shape', async () => {
    await session(open(), { client: 'some-other-client' });
    const src = source(ms(2));
    expect(await read(src)).toEqual([]);
    expect(src.formatNotes()).toBeUndefined();
  });

  it('tells listeners of a change only', async () => {
    await session(finishedTurn());
    const src = source();
    let calls = 0;
    src.onDidChange(() => calls++);
    await src.refresh();
    await src.refresh();
    expect(calls).toBe(1);
  });

  it('has nothing to say about a missing folder, and does nothing once disposed', async () => {
    home = await mkdtemp(join(tmpdir(), 'copilot-home-'));
    const src = source();
    expect(await read(src)).toEqual([]);
    src.dispose();
    await session(finishedTurn());
    expect(await read(src)).toEqual([]);
  });
});
