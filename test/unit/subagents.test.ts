import { appendFile, mkdir, mkdtemp, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { zeroTokens } from '../../src/model/sessionRecord';
import { SUBAGENT_STALE_MS, SubagentTracker } from '../../src/sources/claude/subagents';
import { assistantText, makeClaudeHome, type FakeSession } from '../helpers/claudeHome';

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

describe('SubagentTracker', () => {
  it('counts unfinished, recently written subagents as active', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2))] },
      { id: 'a3', finished: false, background: false, entries: [assistantText('m3', 'Reading.', at(3))] },
    ]);
    const tracker = new SubagentTracker(dir);

    expect(await tracker.refresh(Date.now())).toMatchObject({ active: 2, total: 3, blocking: true });
  });

  it('is not blocking when every active subagent runs in the background', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [] },
      { id: 'a2', finished: false, background: true, entries: [] },
    ]);

    expect(await new SubagentTracker(dir).refresh(Date.now())).toMatchObject({ active: 1, total: 2, blocking: false });
  });

  it('ignores an unfinished subagent that has been silent for 30 minutes', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: false, entries: [assistantText('m1', 'Reading.', at(1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2))] },
    ]);
    const now = Date.now();
    await mtimeAgo(join(dir, 'agent-a1.jsonl'), now, SUBAGENT_STALE_MS + 1);
    await mtimeAgo(join(dir, 'agent-a2.jsonl'), now, SUBAGENT_STALE_MS);

    const info = await new SubagentTracker(dir).refresh(now);

    expect(info).toMatchObject({ active: 1, total: 2, blocking: false });
    expect(info.newestWriteAt).toBeCloseTo(now - SUBAGENT_STALE_MS, -1);
  });

  it('sums subagent tokens and tolerates a missing folder', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: true, background: false, entries: [assistantText('m1', 'Done.', at(1), usage(10, 5, 100, 2))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Scanning.', at(2), usage(1, 2, 3, 4))] },
    ]);
    const missing = new SubagentTracker(join(dir, '..', 'no-such-folder'));

    expect((await new SubagentTracker(dir).refresh(Date.now())).tokens)
      .toEqual({ input: 11, output: 7, cacheRead: 103, cacheWrite: 6 });
    expect(await missing.refresh(Date.now())).toEqual({ active: 0, total: 0, blocking: false, tokens: zeroTokens() });
  });

  it('keeps one reader per file between refreshes and drops a file that is gone', async () => {
    const dir = await subagentsDir([
      { id: 'a1', finished: false, background: true, entries: [assistantText('m1', 'Scanning.', at(1), usage(10, 1))] },
      { id: 'a2', finished: false, background: true, entries: [assistantText('m2', 'Reading.', at(2), usage(5, 1))] },
    ]);
    const tracker = new SubagentTracker(dir);
    await tracker.refresh(Date.now());
    await appendFile(join(dir, 'agent-a1.jsonl'), JSON.stringify(assistantText('m3', 'More.', at(3), usage(20, 2))) + '\n');

    const grown = await tracker.refresh(Date.now());
    await unlink(join(dir, 'agent-a2.jsonl'));
    const shrunk = await tracker.refresh(Date.now());

    expect(grown).toMatchObject({ total: 2, tokens: { input: 35, output: 4 } });
    expect(shrunk).toMatchObject({ active: 1, total: 1, tokens: { input: 30, output: 3 } });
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
    expect(info).toMatchObject({ active: 3, total: 3, blocking: true });
    expect(later).toMatchObject({ active: 0, total: 3, blocking: false });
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

    expect(info).toEqual({ active: 0, total: 0, blocking: false, tokens: zeroTokens() });
  });
});
