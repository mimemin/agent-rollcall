import { appendFile, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { zeroTokens, type TokenTotals } from '../../src/model/sessionRecord';
import {
  COLD_RECHECK_MS, SUBAGENT_RECOUNT_MS, SUBAGENT_STALE_MS, SubagentTracker, type CountJob,
} from '../../src/sources/claude/subagents';
import { TranscriptReader } from '../../src/sources/claude/transcript';
import { assistantText, makeClaudeHome, type FakeSession } from '../helpers/claudeHome';
import { failNext, restoreFs } from '../helpers/failingFs';

afterEach(() => {
  vi.restoreAllMocks();
  restoreFs();
});

const SESSION = '00000000-0000-4000-8000-00000000beef';
/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;
const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({ usage: { input, output, cacheRead, cacheWrite } });

/** The `subagents` folder of one fake session, removed when the test finishes. */
async function subagentsDir(subagents: NonNullable<FakeSession['subagents']>): Promise<string> {
  const { home, cleanup } = await makeClaudeHome([{ pid: 4100, sessionId: SESSION, subagents }]);
  onTestFinished(cleanup);
  return join(home, 'projects', 'C--work-webshop', SESSION, 'subagents');
}

const mtimeAgo = (path: string, now: number, ms: number): Promise<void> =>
  utimes(path, new Date(now - ms), new Date(now - ms));

/** The token totals of one job, read the way the background worker reads them. */
async function readTokens(job: CountJob): Promise<TokenTotals> {
  return (await new TranscriptReader(job.path).refresh()).tokens;
}

/** Counts every job the tracker asks for as of `now`. */
async function countAll(tracker: SubagentTracker, now: number): Promise<void> {
  for (let job = tracker.nextJob(now); job !== undefined; job = tracker.nextJob(now)) {
    tracker.setCount(job, await readTokens(job), now);
  }
}

describe('SubagentTracker', () => {
  it('counts unfinished, recently written subagents as active', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2))] },
      { id: 'a3', finished: false, background: false, entries: [assistantText('m3', 'Reading.', at(3))] },
    ]);
    const tracker = new SubagentTracker(dir);

    expect(await tracker.refresh(Date.now())).toMatchObject({ active: 2, activeBackground: 1, total: 3, blocking: true });
  });

  it('is not blocking when every active subagent runs in the background', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [] },
      { id: 'a2', finished: false, background: true, entries: [] },
    ]);

    expect(await new SubagentTracker(dir).refresh(Date.now())).toMatchObject({ active: 1, activeBackground: 1, total: 2, blocking: false });
  });

  it('keeps a background subagent background when its meta file cannot be read on a later scan', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [assistantText('m1', 'Scanning.', at(1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    const first = await tracker.refresh(now);

    // Caught mid-write: the run shape is unreadable for this scan.
    await writeFile(join(dir, 'agent-a1.meta.json'), '{ "requestShape": "backgr', 'utf8');
    const halfWritten = await tracker.refresh(now + 1000);
    await unlink(join(dir, 'agent-a1.meta.json'));
    const missing = await tracker.refresh(now + 2000);

    expect(first).toMatchObject({ active: 1, activeBackground: 1, blocking: false });
    expect(halfWritten).toMatchObject({ active: 1, activeBackground: 1, blocking: false });
    expect(missing).toMatchObject({ active: 1, activeBackground: 1, blocking: false });
  });

  it('ignores an unfinished subagent that has been silent for 30 minutes', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: false, entries: [assistantText('m1', 'Reading.', at(1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2))] },
    ]);
    const now = Date.now();
    // A second either side of the limit: file times may be stored coarser than a millisecond.
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, SUBAGENT_STALE_MS + 1000);
    await mtimeAgo(join(dir, 'agent-a2.jsonl'), now, SUBAGENT_STALE_MS - 1000);

    const info = await new SubagentTracker(dir).refresh(now);

    expect(info).toMatchObject({ active: 1, total: 2, blocking: false });
    expect(info.newestWriteAt).toBeCloseTo(now - SUBAGENT_STALE_MS + 1000, -1);
  });

  it('names the subagents it counts as active', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [] },
      { id: 'a2', finished: false, background: false, entries: [] },
      { id: 'a3', finished: true, background: true, entries: [] },
    ]);

    const info = await new SubagentTracker(dir).refresh(Date.now());

    expect([...info.activeIds].sort()).toEqual(['a1', 'a2']);
    expect(info.activeBackgroundIds).toEqual(['a1']);
  });

  it('tolerates a missing folder', async () => {
    const dir = await subagentsDir([{ id: 'a1', finished: true, background: false, entries: [] }]);
    const missing = new SubagentTracker(join(dir, '..', 'no-such-folder'));

    expect(await missing.refresh(Date.now())).toEqual({ active: 0, activeBackground: 0, total: 0, blocking: false, tokens: zeroTokens(), activeIds: [], activeBackgroundIds: [] });
  });

  it('reports tokens only when every subagent has been counted', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1), usage(10, 5, 100, 2))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2), usage(1, 2, 3, 4))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();

    const before = await tracker.refresh(now);
    const first = tracker.nextJob(now)!;
    const firstChanged = tracker.setCount(first, await readTokens(first), now);
    const half = tracker.info();
    const second = tracker.nextJob(now)!;
    const secondChanged = tracker.setCount(second, await readTokens(second), now);

    expect(before.tokens).toBeUndefined();
    expect(firstChanged).toBe(false);
    expect(half?.tokens).toBeUndefined();
    expect(secondChanged).toBe(true);
    expect(tracker.info()?.tokens).toEqual({ input: 11, output: 7, cacheRead: 103, cacheWrite: 6 });
    expect(tracker.nextJob(now)).toBeUndefined();
    expect((await tracker.refresh(now)).tokens).toEqual({ input: 11, output: 7, cacheRead: 103, cacheWrite: 6 });
  });

  it('asks for a recount of a grown unfinished subagent at most every 10 seconds and drops a file that is gone', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [assistantText('m1', 'Scanning.', at(1), usage(10, 1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Reading.', at(2), usage(5, 1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    await tracker.refresh(now);
    await countAll(tracker, now);
    await appendFile(join(dir, 'agent-a1.jsonl'), JSON.stringify(assistantText('m3', 'More.', at(3), usage(20, 2))) + '\n');

    await tracker.refresh(now + 1000);
    const tooSoon = tracker.nextJob(now + 1000);
    await tracker.refresh(now + SUBAGENT_RECOUNT_MS);
    const recount = tracker.nextJob(now + SUBAGENT_RECOUNT_MS);
    await countAll(tracker, now + SUBAGENT_RECOUNT_MS);
    const grown = tracker.info();
    await unlink(join(dir, 'agent-a2.jsonl'));
    const shrunk = await tracker.refresh(now + SUBAGENT_RECOUNT_MS);

    expect(tooSoon).toBeUndefined();
    expect(recount).toMatchObject({ path: join(dir, 'agent-a1.jsonl'), finished: false, uncounted: false });
    expect(grown).toMatchObject({ total: 2, tokens: { input: 35, output: 4 } });
    expect(shrunk).toMatchObject({ active: 1, total: 1, tokens: { input: 30, output: 3 } });
  });

  it('keeps the count of a subagent that finished without writing again as its final count', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [assistantText('m1', 'Scanning.', at(1), usage(10, 1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    await tracker.refresh(now);
    await countAll(tracker, now);

    await writeFile(join(dir, 'agent-a1.meta.json'), JSON.stringify({ finished: true, requestShape: 'background' }), 'utf8');
    await tracker.refresh(now + 1000);
    const final = tracker.nextJob(now + 1000);
    tracker.setCount(final!, final!.tokens!, now + 1000);

    expect(final).toMatchObject({ finished: true, uncounted: false, tokens: { input: 10, output: 1 } });
    expect(tracker.nextJob(now + 1000)).toBeUndefined();
    expect(tracker.info()).toMatchObject({ active: 0, total: 1, tokens: { input: 10, output: 1 } });
  });

  it('never touches a finished subagent again', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    // Finished and not written for longer than the re-check delay: settled the first time it is seen.
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, COLD_RECHECK_MS + 1000);
    const first = await tracker.refresh(now);

    // A directory cannot be read, stat-ed as a file or parsed: any touch would change the answer or throw.
    await rm(join(dir, 'agent-a1.jsonl'));
    await rm(join(dir, 'agent-a1.meta.json'));
    await mkdir(join(dir, 'agent-a1.jsonl'));
    await mkdir(join(dir, 'agent-a1.meta.json'));
    const second = await tracker.refresh(now + 1000);
    const later = await tracker.refresh(now + 2 * COLD_RECHECK_MS + 1000);

    expect(first).toMatchObject({ active: 1, total: 2 });
    expect(second).toMatchObject({ active: 1, total: 2, newestWriteAt: first.newestWriteAt });
    expect(later).toMatchObject({ active: 1, total: 2, newestWriteAt: first.newestWriteAt });
  });

  it('checks a newly finished subagent once more after 30 seconds and recounts it if it grew', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1), usage(10, 1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    await tracker.refresh(now);
    await countAll(tracker, now);
    // The last line lands after the meta said finished.
    await appendFile(join(dir, 'agent-a1.jsonl'), JSON.stringify(assistantText('m2', 'Really done.', at(2), usage(5, 1))) + '\n');

    await tracker.refresh(now + 1000);
    const tooSoon = tracker.nextJob(now + 1000);
    await tracker.refresh(now + COLD_RECHECK_MS);
    const recount = tracker.nextJob(now + COLD_RECHECK_MS);
    await countAll(tracker, now + COLD_RECHECK_MS);
    const counted = tracker.info();
    await rm(join(dir, 'agent-a1.jsonl'));
    await mkdir(join(dir, 'agent-a1.jsonl'));
    const settled = await tracker.refresh(now + 3 * COLD_RECHECK_MS);

    expect(tooSoon).toBeUndefined();
    expect(recount).toMatchObject({ finished: true, uncounted: false });
    expect(recount?.tokens).toBeUndefined();
    expect(counted).toMatchObject({ total: 1, tokens: { input: 15, output: 2 } });
    expect(settled).toMatchObject({ total: 1, tokens: { input: 15, output: 2 } });
  });

  it('stats a finished subagent again once its count came up short', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [
        assistantText('m1', 'Reviewing the cart.', at(1), usage(10, 1)),
        assistantText('m2', 'Done.', at(2), usage(5, 1)),
      ] },
    ]);
    const now = Date.now();
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, COLD_RECHECK_MS + 1000);
    const tracker = new SubagentTracker(dir);
    await tracker.refresh(now);
    const first = tracker.nextJob(now)!;
    await writeFile(join(dir, 'agent-a1.jsonl'), JSON.stringify(assistantText('m1', 'Done.', at(1), usage(10, 1))) + '\n');

    tracker.setFailed(first, now);
    await tracker.refresh(now + 1000);
    await tracker.refresh(now + COLD_RECHECK_MS);
    const retry = tracker.nextJob(now + COLD_RECHECK_MS);

    expect(retry).toMatchObject({ finished: true, uncounted: true });
    expect(retry?.size).toBeLessThan(first.size);
  });

  it('keeps a listed subagent whose stat fails in the total, so no partial sum is reported', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [assistantText('m1', 'Scanning.', at(1), usage(10, 1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Reading.', at(2), usage(5, 1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    const now = Date.now();
    await tracker.refresh(now);
    await countAll(tracker, now);
    await writeFile(join(dir, 'agent-a3.jsonl'), JSON.stringify(assistantText('m3', 'Starting.', at(3), usage(1, 1))) + '\n');
    failNext('stat', 'agent-a1.jsonl', 'agent-a3.jsonl');

    const locked = await tracker.refresh(now + 1000);
    const lockedJob = tracker.nextJob(now + 1000);
    const unlocked = await tracker.refresh(now + 2000);

    expect(locked).toMatchObject({ active: 2, total: 3 });
    expect(locked.tokens).toBeUndefined();
    expect(lockedJob).toBeUndefined();
    expect(unlocked).toMatchObject({ active: 3, total: 3 });
    expect(tracker.nextJob(now + 2000)).toMatchObject({ path: join(dir, 'agent-a3.jsonl'), uncounted: true });
  });

  it('re-checks a cold unfinished subagent at most every 30 seconds', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: false, entries: [assistantText('m1', 'Reading.', at(1))] },
    ]);
    const now = Date.now();
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, SUBAGENT_STALE_MS + 1);
    const tracker = new SubagentTracker(dir);
    const cold = await tracker.refresh(now);
    await appendFile(join(dir, 'agent-a1.jsonl'), JSON.stringify(assistantText('m2', 'Back.', Date.now())) + '\n');

    const soon = await tracker.refresh(now + 1000);
    const later = await tracker.refresh(now + COLD_RECHECK_MS + 1000);

    expect(cold).toMatchObject({ active: 0, total: 1 });
    expect(soon).toMatchObject({ active: 0, total: 1 });
    expect(later).toMatchObject({ active: 1, total: 1, blocking: true });
  });

  it('counts a subagent with a missing or malformed meta file as not finished', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: true, entries: [] },
      { id: 'a2', finished: true, background: true, entries: [] },
      { id: 'a3', finished: true, background: true, entries: [] },
    ]);
    await unlink(join(dir, 'agent-a1.meta.json'));
    await writeFile(join(dir, 'agent-a2.meta.json'), '{ "finished": tru', 'utf8');
    await writeFile(join(dir, 'agent-a3.meta.json'), JSON.stringify({ finished: 'true', requestShape: 'background' }), 'utf8');
    const now = Date.now();

    const info = await new SubagentTracker(dir).refresh(now);
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, SUBAGENT_STALE_MS + 1);
    await mtimeAgo(join(dir, 'agent-a2.jsonl'), now, SUBAGENT_STALE_MS + 1);
    await mtimeAgo(join(dir, 'agent-a3.jsonl'), now, SUBAGENT_STALE_MS + 1);
    const later = await new SubagentTracker(dir).refresh(now);

    // a1 and a2 have no readable requestShape, so nothing says they run in the background.
    expect(info).toMatchObject({ active: 3, activeBackground: 1, total: 3, blocking: true });
    expect(later).toMatchObject({ active: 0, activeBackground: 0, total: 3, blocking: false });
  });

  it('ignores files that are not subagent transcripts', async () => {
    const dir = await subagentsDir([{ id: 'a1', finished: false, background: true, entries: [] }]);
    await writeFile(join(dir, 'notes.jsonl'), '', 'utf8');
    await writeFile(join(dir, 'agent-a2.jsonl.bak'), '', 'utf8');
    await writeFile(join(dir, 'agent-.jsonl'), '', 'utf8');
    await mkdir(join(dir, 'agent-a3.jsonl'));

    expect(await new SubagentTracker(dir).refresh(Date.now())).toMatchObject({ active: 1, total: 1 });
  });

  it('reports no newest write for an empty folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rollcall-subagents-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));

    const info = await new SubagentTracker(dir).refresh(Date.now());

    expect(info).toEqual({ active: 0, activeBackground: 0, total: 0, blocking: false, tokens: zeroTokens(), activeIds: [], activeBackgroundIds: [] });
  });
});
