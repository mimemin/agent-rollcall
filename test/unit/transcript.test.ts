import { appendFile, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MAX_LAST_TEXT, TASK_TOOL_NAMES, TranscriptReader } from '../../src/sources/claude/transcript';
import { aiTitle, assistantText, assistantToolUse, toolResult, userPrompt } from '../helpers/claudeHome';
import { failNext, restoreFs } from '../helpers/failingFs';

const SESSION = '00000000-0000-4000-8000-00000000abcd';
/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;
const line = (entry: object): string => JSON.stringify(entry) + '\n';
const jsonl = (entries: object[]): string => entries.map(line).join('');

/** A `user` entry answering one tool call with the given content; the factory's result text is always 'ok'. */
function taskResult(toolUseId: string, content: string | object[], when: number, isError?: boolean): object {
  const entry = toolResult(toolUseId, when) as { message: { content: Record<string, unknown>[] } };
  const block = { ...entry.message.content[0], content, ...(isError === undefined ? {} : { is_error: isError }) };
  return { ...entry, message: { ...entry.message, content: [block] } };
}

/** A path to a transcript file in a new temp folder that is removed when the test finishes. */
async function transcriptPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-transcript-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, `${SESSION}.jsonl`);
}

async function readerFor(entries: object[]): Promise<{ path: string; reader: TranscriptReader }> {
  const path = await transcriptPath();
  await writeFile(path, jsonl(entries), 'utf8');
  return { path, reader: new TranscriptReader(path) };
}

afterEach(() => {
  vi.restoreAllMocks();
  restoreFs();
});

describe('TranscriptReader', () => {
  it('counts a response written as several entries once', async () => {
    const big = { input: 10, output: 5, cacheRead: 100, cacheWrite: 2 };
    const { reader } = await readerFor([
      assistantText('m1', 'Checking the form.', at(1), { usage: big }),
      assistantToolUse('m1', 'tu1', 'Read', { file_path: 'src/order.ts' }, at(2), { usage: big }),
      assistantText('m2', 'Done.', at(3), { usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }),
    ]);

    const s = await reader.refresh();

    expect(s.tokens).toEqual({ input: 11, output: 6, cacheRead: 101, cacheWrite: 3 });
    expect(s.contextSize).toBe(3);
  });

  it('reports title, model, effort and branch from the latest entries', async () => {
    const { reader } = await readerFor([
      aiTitle(SESSION, 'Form work'),
      userPrompt('Validate the order form', at(1)),
      assistantText('m1', 'Looking.', at(2), { model: 'claude-old', effort: 'low', branch: 'main' }),
      assistantText('m2', 'Validating.', at(3), { model: 'claude-x', effort: 'high', branch: 'feature/order-form' }),
      aiTitle(SESSION, 'Order form validation'),
    ]);

    const s = await reader.refresh();

    expect(s.title).toBe('Order form validation');
    expect(s.model).toBe('claude-x');
    expect(s.effort).toBe('high');
    expect(s.branch).toBe('feature/order-form');
    expect(s.cwd).toBe(String.raw`C:\work\webshop`);
    expect(s.lastAssistantAt).toBe(at(3));
    expect(s.lastEntryAt).toBe(at(3));
  });

  it('keeps the last text block and names the current tool', async () => {
    const { reader } = await readerFor([
      assistantText('m1', 'Looking at the form.', at(1)),
      assistantText('m2', 'Running the tests now.', at(2), { stopReason: 'tool_use' }),
      assistantToolUse('m2', 'tu1', 'Bash', { command: 'npm run test', description: 'Run the tests' }, at(3)),
    ]);

    const s = await reader.refresh();

    expect(s.lastText).toBe('Running the tests now.');
    expect(s.lastTextAt).toBe(at(2));
    expect(s.activity).toBe('Bash: npm run test');
  });

  it('cuts the activity to one line of at most 80 characters, or the tool name alone', async () => {
    const long = await readerFor([assistantToolUse('m1', 'tu1', 'Bash', { command: 'x'.repeat(200) }, at(1))]);
    const bare = await readerFor([assistantToolUse('m1', 'tu1', 'TaskList', {}, at(1))]);

    const activity = (await long.reader.refresh()).activity ?? '';

    expect(activity.startsWith('Bash: xxx')).toBe(true);
    expect(activity.length).toBeLessThanOrEqual(80);
    expect(activity).not.toContain('\n');
    expect((await bare.reader.refresh()).activity).toBe('TaskList');
  });

  it('takes the first line of a multi-line input value', async () => {
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'Bash', { timeout: 5, command: 'npm run test\nnpm run lint' }, at(1)),
    ]);

    expect((await reader.refresh()).activity).toBe('Bash: npm run test');
  });

  it('marks the turn ended on end_turn and not ended after a new prompt', async () => {
    const { path, reader } = await readerFor([
      userPrompt('Validate the order form', at(1)),
      assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(2)),
    ]);
    expect((await reader.refresh()).turnEnded).toBe(false);

    await appendFile(path, line(toolResult('tu1', at(3))), 'utf8');
    expect((await reader.refresh()).turnEnded).toBe(false);

    await appendFile(path, line(assistantText('m2', 'All tests pass.', at(4))), 'utf8');
    expect((await reader.refresh()).turnEnded).toBe(true);

    await appendFile(path, line(userPrompt('Now the checkout page', at(5))), 'utf8');
    expect((await reader.refresh()).turnEnded).toBe(false);
  });

  it('counts stop_sequence as an ended turn', async () => {
    const { reader } = await readerFor([assistantText('m1', 'Stopped.', at(1), { stopReason: 'stop_sequence' })]);

    expect((await reader.refresh()).turnEnded).toBe(true);
  });

  it('ends an ended turn on an isMeta user entry, and leaves the other fields as they were', async () => {
    const meta = { ...userPrompt('<local-command-stdout>done</local-command-stdout>', at(2)), isMeta: true };
    const { path, reader } = await readerFor([assistantText('m1', 'All tests pass.', at(1))]);
    const before = await reader.refresh();

    await appendFile(path, line(meta), 'utf8');
    const after = await reader.refresh();

    expect(before.turnEnded).toBe(true);
    expect(after.turnEnded).toBe(false);
    expect({ ...after, turnEnded: true, lastEntryAt: before.lastEntryAt }).toEqual(before);
  });

  it('keeps an ended turn ended after a tool result alone', async () => {
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(1)),
      toolResult('tu1', at(2)),
      assistantText('m2', 'All tests pass.', at(3)),
      toolResult('tu0', at(4)),
    ]);

    expect((await reader.refresh()).turnEnded).toBe(true);
  });

  it('reports the unanswered tool call as pending and clears it on its result', async () => {
    const { path, reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(1)),
    ]);
    expect((await reader.refresh()).pendingTool).toEqual({ id: 'tu1', name: 'Bash', label: 'Bash: npm run test' });

    await appendFile(path, line(toolResult('tu1', at(2))), 'utf8');
    expect((await reader.refresh()).pendingTool).toBeUndefined();
  });

  it('keeps an earlier call pending when only a later parallel call is answered', async () => {
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(1)),
      assistantToolUse('m1', 'tu2', 'Read', { file_path: 'src/order.ts' }, at(1)),
      toolResult('tu2', at(2)),
    ]);

    expect((await reader.refresh()).pendingTool).toEqual({ id: 'tu1', name: 'Bash', label: 'Bash: npm run test' });
  });

  it('collects task-tool calls in order', async () => {
    const create = { subject: 'Validate the order form', description: 'Validate the order form' };
    const todos = { todos: [{ content: 'Validate the order form', status: 'in_progress' }] };
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'TaskCreate', create, at(1)),
      toolResult('tu1', at(2)),
      assistantToolUse('m2', 'tu2', 'Bash', { command: 'npm run test' }, at(3)),
      assistantToolUse('m3', 'tu3', 'TaskUpdate', { taskId: '1', status: 'completed' }, at(4)),
      assistantToolUse('m4', 'tu4', 'TodoWrite', todos, at(5)),
    ]);

    const s = await reader.refresh();

    expect([...TASK_TOOL_NAMES].sort()).toEqual(['TaskCreate', 'TaskUpdate', 'TodoWrite']);
    expect(s.taskCalls).toEqual([
      { tool: 'TaskCreate', toolUseId: 'tu1', input: create, at: at(1), resultText: 'ok', isError: false },
      { tool: 'TaskUpdate', toolUseId: 'tu3', input: { taskId: '1', status: 'completed' }, at: at(4) },
      { tool: 'TodoWrite', toolUseId: 'tu4', input: todos, at: at(5) },
    ]);
  });

  it('attaches a TaskCreate result that names the task id', async () => {
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(1)),
      assistantToolUse('m2', 'tu2', 'Bash', { command: 'npm run test' }, at(2)),
      taskResult('tu2', 'all green', at(3)),
      taskResult('tu1', 'Task #1 created successfully: Validate the order form', at(4)),
    ]);

    const [call] = (await reader.refresh()).taskCalls;

    expect(call).toEqual({
      tool: 'TaskCreate', toolUseId: 'tu1', input: { subject: 'Validate the order form' }, at: at(1),
      resultText: 'Task #1 created successfully: Validate the order form', isError: false,
    });
  });

  it('marks a task call whose result is an error', async () => {
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(1)),
      taskResult('tu1', [{ type: 'text', text: 'Task list is locked' }], at(2), true),
    ]);

    const [call] = (await reader.refresh()).taskCalls;

    expect(call?.isError).toBe(true);
    expect(call?.resultText).toBe('Task list is locked');
  });

  it('keeps only the latest TodoWrite call', async () => {
    const older = { todos: [{ content: 'Validate the order form', status: 'pending' }] };
    const newer = { todos: [{ content: 'Validate the order form', status: 'completed' }] };
    const { reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'TodoWrite', older, at(1)),
      assistantToolUse('m2', 'tu2', 'TaskUpdate', { taskId: '1', status: 'in_progress' }, at(2)),
      assistantToolUse('m3', 'tu3', 'TodoWrite', newer, at(3)),
    ]);

    const calls = (await reader.refresh()).taskCalls;

    expect(calls.map((c) => c.toolUseId)).toEqual(['tu2', 'tu3']);
    expect(calls[1]?.input).toEqual(newer);
  });

  it('lands a result read in a later refresh on the right task call', async () => {
    const { path, reader } = await readerFor([
      assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(1)),
      assistantToolUse('m2', 'tu2', 'TaskCreate', { subject: 'Test the checkout' }, at(2)),
    ]);
    const before = await reader.refresh();

    await appendFile(path, line(taskResult('tu2', 'Task #2 created successfully: Test the checkout', at(3))), 'utf8');
    const after = await reader.refresh();

    expect(after.taskCalls.map((c) => c.resultText)).toEqual([undefined, 'Task #2 created successfully: Test the checkout']);
    expect(before.taskCalls[1]?.resultText).toBeUndefined();
  });

  it('bounds free-text fields and strips control characters from tool names', async () => {
    const { reader } = await readerFor([
      aiTitle(SESSION, 'T'.repeat(500)),
      assistantToolUse('m1', 'tu1', 'Ba\u001b[31msh\u0007', { command: 'npm run test' }, at(1)),
    ]);

    const s = await reader.refresh();

    expect(s.title?.length).toBeLessThanOrEqual(200);
    expect(s.title?.startsWith('TTT')).toBe(true);
    expect(s.activity).toBe('Ba[31msh: npm run test');
    expect(s.pendingTool).toEqual({ id: 'tu1', name: 'Ba[31msh', label: 'Ba[31msh: npm run test' });
  });

  it('reads only what was appended', async () => {
    const first = jsonl([aiTitle(SESSION, 'Order form validation'), assistantText('m1', 'Looking.', at(1))]);
    const { path, reader } = await readerFor([]);
    await writeFile(path, first, 'utf8');
    const before = await reader.refresh();

    // Blank out the bytes already read, keeping the size: a reader that went back to 0 would lose the title.
    const added = assistantText('m2', 'Running the tests now.', at(2), {
      usage: { input: 4, output: 7, cacheRead: 20, cacheWrite: 1 },
    });
    await writeFile(path, ' '.repeat(Buffer.byteLength(first)) + line(added), 'utf8');
    const after = await reader.refresh();

    expect(after.title).toBe('Order form validation');
    expect(after.lastText).toBe('Running the tests now.');
    expect(after.tokens).toEqual({
      input: before.tokens.input + 4, output: before.tokens.output + 7,
      cacheRead: before.tokens.cacheRead + 20, cacheWrite: before.tokens.cacheWrite + 1,
    });
  });

  it('keeps a half-written last line for the next read', async () => {
    const { path, reader } = await readerFor([assistantText('m1', 'Looking.', at(1))]);
    const before = await reader.refresh();
    // A task call is collected per call, not per message id, so a second read would show twice.
    const next = line(assistantToolUse('m2', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(2)));

    await appendFile(path, next.slice(0, 40), 'utf8');
    expect(await reader.refresh()).toEqual(before);

    await appendFile(path, next.slice(40), 'utf8');
    await reader.refresh();
    const after = await reader.refresh();

    expect(after.taskCalls.map((c) => c.tool)).toEqual(['TaskCreate']);
    expect(after.tokens.output).toBe(before.tokens.output + 10);
  });

  it('keeps a character split across two reads intact', async () => {
    const path = await transcriptPath();
    const bytes = Buffer.from(line(assistantText('m1', 'Sipariş formu hazır 😀', at(1))), 'utf8');
    const reader = new TranscriptReader(path);
    // Cut after the first two bytes of the 4-byte emoji: the other two arrive on the next read.
    const cut = bytes.indexOf(Buffer.from('😀', 'utf8')) + 2;

    await writeFile(path, bytes.subarray(0, cut));
    await reader.refresh();
    await appendFile(path, bytes.subarray(cut));
    const s = await reader.refresh();

    expect(s.lastText).toBe('Sipariş formu hazır 😀');
  });

  it('keeps a Turkish letter split across two reads intact', async () => {
    const path = await transcriptPath();
    const bytes = Buffer.from(line(assistantText('m1', 'Sipariş formu', at(1))), 'utf8');
    const reader = new TranscriptReader(path);
    const cut = bytes.indexOf(Buffer.from('ş', 'utf8')) + 1;

    await writeFile(path, bytes.subarray(0, cut));
    await reader.refresh();
    await appendFile(path, bytes.subarray(cut));

    expect((await reader.refresh()).lastText).toBe('Sipariş formu');
  });

  it('starts over when the file shrinks', async () => {
    const { path, reader } = await readerFor([
      aiTitle(SESSION, 'Order form validation'),
      assistantText('m1', 'Looking at the form.', at(1), { usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 2 } }),
      assistantToolUse('m2', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(2)),
    ]);
    await reader.refresh();

    await writeFile(path, line(assistantText('m9', 'Fresh start.', at(9), {
      usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    })), 'utf8');
    const s = await reader.refresh();

    expect(s.title).toBeUndefined();
    expect(s.lastText).toBe('Fresh start.');
    expect(s.tokens).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
    expect(s.taskCalls).toEqual([]);
    expect(s.pendingTool).toBeUndefined();
    expect(s.activity).toBeUndefined();
  });

  it('starts over when the file is replaced by a larger one', async () => {
    const { path, reader } = await readerFor([
      aiTitle(SESSION, 'Order form validation'),
      assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Validate the order form' }, at(1)),
    ]);
    const before = await reader.refresh();
    const sibling = `${path}.new`;
    await writeFile(sibling, jsonl([
      assistantText('m8', 'A different session file with more text than the first one had.', at(8)),
      assistantText('m9', 'Fresh start.', at(9), { usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }),
    ]), 'utf8');

    await rename(sibling, path);
    const s = await reader.refresh();

    expect(before.title).toBe('Order form validation');
    expect(s.title).toBeUndefined();
    expect(s.taskCalls).toEqual([]);
    expect(s.lastText).toBe('Fresh start.');
    expect(s.tokens).toEqual({ input: 4, output: 12, cacheRead: 3, cacheWrite: 4 });
  });

  it('reads CRLF line endings', async () => {
    const path = await transcriptPath();
    await writeFile(path, [
      aiTitle(SESSION, 'Order form validation'),
      assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(1)),
    ].map((e) => JSON.stringify(e) + '\r\n').join(''), 'utf8');

    const s = await new TranscriptReader(path).refresh();

    expect(s.title).toBe('Order form validation');
    expect(s.activity).toBe('Bash: npm run test');
  });

  it('returns the empty summary once a read file is deleted', async () => {
    const { path, reader } = await readerFor([aiTitle(SESSION, 'Order form validation'), assistantText('m1', 'Hi.', at(1))]);
    await reader.refresh();

    await unlink(path);
    const s = await reader.refresh();

    expect(s).toEqual({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turnEnded: false, taskCalls: [] });
  });

  it('skips malformed lines and unknown entry types without throwing', async () => {
    const path = await transcriptPath();
    const blob = {
      type: 'api-request-blob', timestamp: new Date(at(3)).toISOString(),
      message: {
        id: 'm-blob', role: 'assistant', stop_reason: 'end_turn',
        content: [{ type: 'tool_use', id: 'tu-copy', name: 'TaskCreate', input: { subject: 'Copy' } }],
        usage: { input_tokens: 500, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    };
    const wrongTypes = {
      type: 'assistant', timestamp: 12, gitBranch: 7, effort: null,
      message: { id: 'm-bad', model: 3, content: 'not an array', usage: { input_tokens: '10', output_tokens: 2 } },
    };
    await writeFile(path, [
      '{not json',
      '',
      '[1,2,3]',
      'null',
      JSON.stringify({ type: 'cost-state', costUSD: 1 }),
      JSON.stringify({ type: 'assistant', message: 'nope' }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }, 5, null] } }),
      JSON.stringify(assistantToolUse('m1', 'tu1', 'Bash', { command: 'npm run test' }, at(1))),
      JSON.stringify(wrongTypes),
      JSON.stringify(blob),
      '',
    ].join('\n'), 'utf8');
    const reader = new TranscriptReader(path);

    const s = await reader.refresh();

    expect(s.activity).toBe('Bash: npm run test');
    expect(s.pendingTool?.id).toBe('tu1');
    expect(s.taskCalls).toEqual([]);
    expect(s.tokens).toEqual({ input: 3, output: 12, cacheRead: 0, cacheWrite: 0 });
    expect(s.turnEnded).toBe(false);
    expect(s.model).toBe('claude-sonnet-4-6');
    expect(s.branch).toBe('main');
    expect(s.effort).toBe('high');
    expect(s.lastAssistantAt).toBe(at(1));
    expect(s.lastEntryAt).toBe(at(3));
  });

  it('returns an empty summary for a missing file', async () => {
    const reader = new TranscriptReader(join(await transcriptPath(), 'nope.jsonl'));

    const s = await reader.refresh();

    expect(s.tokens).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(s.turnEnded).toBe(false);
    expect(s.taskCalls).toEqual([]);
    expect(s.title).toBeUndefined();
  });

  it('bounds a huge text block', async () => {
    const huge = 'a'.repeat(1024 * 1024 - 3) + 'end';
    const { reader } = await readerFor([assistantText('m1', huge, at(1))]);

    const s = await reader.refresh();

    expect(s.lastText?.length).toBeLessThanOrEqual(MAX_LAST_TEXT + 1);
    expect(s.lastText?.startsWith('…')).toBe(true);
    expect(s.lastText?.endsWith('aend')).toBe(true);
  });

  it('holds no read buffer between refreshes', async () => {
    // More than one read chunk, so a kept chunk buffer would be at least a megabyte.
    const filler = 'x'.repeat(2000);
    const { path, reader } = await readerFor(Array.from({ length: 700 }, (_, n) => assistantText(`m${n}`, filler, at(n))));
    await reader.refresh();
    await appendFile(path, line(assistantText('m-last', 'Done', at(800))).slice(0, 40), 'utf8');
    await reader.refresh();

    const buffers = Object.values(reader).filter((value): value is Buffer => Buffer.isBuffer(value));
    for (const buffer of buffers) expect(buffer.buffer.byteLength).toBeLessThan(64 * 1024);
    expect(reader.consumed).toBeGreaterThan(1024 * 1024);
  });

  it('reports whether the last read reached the end of the file', async () => {
    const { path, reader } = await readerFor([aiTitle(SESSION, 'Order form validation')]);
    const unread = reader.atEnd;
    failNext('open', `${SESSION}.jsonl`);
    await reader.refresh();
    const locked = reader.atEnd;

    const s = await reader.refresh();
    const done = reader.atEnd;
    await unlink(path);
    await reader.refresh();

    expect(unread).toBe(false);
    expect(locked).toBe(false);
    expect(s.title).toBe('Order form validation');
    expect(done).toBe(true);
    // A transcript that is gone has no end to reach: what it held is unknown now.
    expect(reader.atEnd).toBe(false);
  });

  it('serialises overlapping refreshes so nothing is counted twice', async () => {
    const { reader } = await readerFor([assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Validate' }, at(1))]);

    const [a, b] = await Promise.all([reader.refresh(), reader.refresh()]);

    expect(a.taskCalls).toHaveLength(1);
    expect(b.taskCalls).toHaveLength(1);
  });
});
