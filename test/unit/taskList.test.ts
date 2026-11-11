import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { readTaskProgress } from '../../src/sources/claude/taskList';
import { TranscriptReader, type TaskCall } from '../../src/sources/claude/transcript';
import { assistantToolUse, toolResult } from '../helpers/claudeHome';

/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;

let useCounter = 0;
const nextUse = (): string => `toolu_${String(++useCounter).padStart(4, '0')}`;

/** A `TaskCreate` call as the reader hands it over, answered with the result text the internals note records. */
function create(subject: string, taskId?: string, extra: Partial<TaskCall> = {}): TaskCall {
  return {
    tool: 'TaskCreate', toolUseId: nextUse(), input: { subject, description: subject },
    ...(taskId === undefined ? {} : { resultText: `Task #${taskId} created successfully: ${subject}`, isError: false }),
    ...extra,
  };
}

/** A `TaskUpdate` call, answered with the recorded result text. */
function update(taskId: string, fields: Record<string, unknown>, extra: Partial<TaskCall> = {}): TaskCall {
  return {
    tool: 'TaskUpdate', toolUseId: nextUse(), input: { taskId, ...fields },
    resultText: `Updated task #${taskId} status`, isError: false, ...extra,
  };
}

/** A `TodoWrite` call carrying the whole list. */
function todoWrite(todos: unknown, extra: Partial<TaskCall> = {}): TaskCall {
  return { tool: 'TodoWrite', toolUseId: nextUse(), input: { todos }, ...extra };
}

const SUBJECTS = [
  'Order form', 'Cart totals', 'Checkout flow', 'Payment step', 'Settings page',
  'Search filters', 'Product images', 'Invoice mail', 'Release notes',
];

describe('readTaskProgress', () => {
  it('reports 4 of 9 with the in-progress item as current', () => {
    const calls = [
      ...SUBJECTS.map((subject, i) => create(subject, String(i + 1))),
      update('1', { status: 'completed' }),
      update('2', { status: 'completed' }),
      update('7', { status: 'in_progress' }),
      update('3', { status: 'completed' }),
      update('4', { status: 'completed' }),
      update('5', { status: 'in_progress' }),
    ];

    const progress = readTaskProgress(calls);

    expect(progress).toEqual({
      done: 4, total: 9, current: 'Settings page',
      items: [
        { label: 'Order form', status: 'done' },
        { label: 'Cart totals', status: 'done' },
        { label: 'Checkout flow', status: 'done' },
        { label: 'Payment step', status: 'done' },
        { label: 'Settings page', status: 'inProgress' },
        { label: 'Search filters', status: 'pending' },
        { label: 'Product images', status: 'inProgress' },
        { label: 'Invoice mail', status: 'pending' },
        { label: 'Release notes', status: 'pending' },
      ],
    });
  });

  it('follows status changes made by later calls', () => {
    const base = [create('Order form', '1'), create('Cart totals', '2')];
    const started = readTaskProgress([...base, update('1', { status: 'in_progress' })]);
    const finished = readTaskProgress([
      ...base,
      update('1', { status: 'in_progress' }),
      update('1', { status: 'completed' }),
      update('2', { status: 'in_progress' }),
      update('2', { subject: 'Cart totals with tax' }),
    ]);
    const reopened = readTaskProgress([
      ...base, update('1', { status: 'completed' }), update('1', { status: 'pending' }),
    ]);

    expect(started).toMatchObject({ done: 0, total: 2, current: 'Order form' });
    expect(finished).toEqual({
      done: 1, total: 2, current: 'Cart totals with tax',
      items: [{ label: 'Order form', status: 'done' }, { label: 'Cart totals with tax', status: 'inProgress' }],
    });
    expect(reopened).toMatchObject({ done: 0, total: 2, items: [{ status: 'pending' }, { status: 'pending' }] });
    expect(reopened).not.toHaveProperty('current');
  });

  it('returns undefined without task calls or for an unknown shape', () => {
    expect(readTaskProgress([])).toBeUndefined();
    expect(readTaskProgress([{ tool: 'TaskCreate', toolUseId: nextUse(), input: 'Order form' }])).toBeUndefined();
    expect(readTaskProgress([{ tool: 'TaskCreate', toolUseId: nextUse(), input: { description: 'no subject' } }]))
      .toBeUndefined();
    expect(readTaskProgress([{ tool: 'TaskCreate', toolUseId: nextUse(), input: { subject: 42 } }])).toBeUndefined();
    expect(readTaskProgress([{ tool: 'TaskCreate', toolUseId: nextUse(), input: { subject: '  ' } }])).toBeUndefined();
    expect(readTaskProgress([{ tool: 'TaskList', toolUseId: nextUse(), input: {} }])).toBeUndefined();
    expect(readTaskProgress([todoWrite('Order form')])).toBeUndefined();
    expect(readTaskProgress([todoWrite([{ content: 'Order form', status: 'blocked' }])])).toBeUndefined();
    expect(readTaskProgress([todoWrite([])])).toBeUndefined();
    expect(readTaskProgress([update('1', { status: 'completed' })])).toBeUndefined();
  });

  it('drops a create whose result is an error and lists one whose result has not arrived', () => {
    const progress = readTaskProgress([
      create('Order form', '1'),
      create('Cart totals', undefined, { resultText: 'Error: task list is locked', isError: true }),
      create('Checkout flow'),
    ]);

    expect(progress).toEqual({
      done: 0, total: 2,
      items: [{ label: 'Order form', status: 'pending' }, { label: 'Checkout flow', status: 'pending' }],
    });
  });

  it('applies an update only to a task whose id is known', () => {
    const progress = readTaskProgress([
      create('Order form', '1'),
      create('Cart totals'),
      update('2', { status: 'completed' }),
      update('9', { status: 'completed' }),
      update('1', { status: 'in_progress' }),
    ]);

    expect(progress).toMatchObject({
      done: 0, total: 2, current: 'Order form',
      items: [{ label: 'Order form', status: 'inProgress' }, { label: 'Cart totals', status: 'pending' }],
    });
  });

  it('removes a deleted task and ignores updates that failed or have an unknown shape', () => {
    const progress = readTaskProgress([
      create('Order form', '1'),
      create('Cart totals', '2'),
      create('Checkout flow', '3'),
      update('2', { status: 'deleted' }),
      update('1', { status: 'completed' }, { resultText: 'Error: no such task', isError: true }),
      update('1', { status: 'blocked' }),
      update('1', { status: 'completed', subject: 7 }),
      { tool: 'TaskUpdate', toolUseId: nextUse(), input: { taskId: 3, status: 'completed' } },
      { tool: 'TaskUpdate', toolUseId: nextUse(), input: null },
      update('3', { status: 'completed' }),
    ]);

    expect(progress).toEqual({
      done: 1, total: 2,
      items: [{ label: 'Order form', status: 'pending' }, { label: 'Checkout flow', status: 'done' }],
    });
  });

  it('does not take an inherited object key for a status', () => {
    const progress = readTaskProgress([
      create('Order form', '1'),
      update('1', { status: 'constructor' }),
      update('1', { status: 'toString' }),
    ]);

    expect(progress?.items).toEqual([{ label: 'Order form', status: 'pending' }]);
    expect(readTaskProgress([todoWrite([{ content: 'Order form', status: '__proto__' }])])).toBeUndefined();
  });

  it('lets a later create that reports a known id replace the older task', () => {
    const progress = readTaskProgress([
      create('Order form', '1'),
      create('Cart totals', '2'),
      create('Settings page', '1'),
      update('1', { status: 'in_progress' }),
    ]);

    expect(progress?.items).toEqual([
      { label: 'Cart totals', status: 'pending' }, { label: 'Settings page', status: 'inProgress' },
    ]);
  });

  it('returns undefined when every task was deleted', () => {
    expect(readTaskProgress([create('Order form', '1'), update('1', { status: 'deleted' })])).toBeUndefined();
  });

  it('treats a repeated tool-use id as one call and keeps the copy that has a result', () => {
    const answered = create('Order form', '1');
    const unanswered: TaskCall = { tool: answered.tool, toolUseId: answered.toolUseId, input: answered.input };
    const done = update('1', { status: 'completed' });

    const progress = readTaskProgress([unanswered, answered, done, { ...done }]);

    expect(progress).toEqual({ done: 1, total: 1, items: [{ label: 'Order form', status: 'done' }] });
  });

  it('cleans item labels of control characters and clamps them to 200 characters', () => {
    const progress = readTaskProgress([
      create('Order\u0000 form\u001b[31m\nvalidation', '1'),
      create('x'.repeat(500), '2'),
    ]);

    const labels = progress?.items.map((item) => item.label) ?? [];
    expect(labels[0]).toBe('Order form[31m validation');
    expect(labels[1]).toHaveLength(200);
    expect(labels[1].endsWith('…')).toBe(true);
  });

  it('reads the whole list from a TodoWrite call', () => {
    const progress = readTaskProgress([
      todoWrite([
        { content: 'Order form', status: 'completed', activeForm: 'Validating the order form' },
        { content: 'Settings page', status: 'in_progress', activeForm: 'Building the settings page' },
        { content: 'Release notes', status: 'pending', activeForm: 'Writing release notes' },
        { content: 'Unknown status', status: 'blocked' },
        { status: 'pending' },
        'Not an item',
      ]),
    ]);

    expect(progress).toEqual({
      done: 1, total: 3, current: 'Settings page',
      items: [
        { label: 'Order form', status: 'done' },
        { label: 'Settings page', status: 'inProgress' },
        { label: 'Release notes', status: 'pending' },
      ],
    });
  });

  it('returns undefined when the latest TodoWrite call failed', () => {
    const failed = todoWrite([{ content: 'Order form', status: 'pending' }], { resultText: 'Error', isError: true });

    expect(readTaskProgress([failed])).toBeUndefined();
  });

  it('reads the list of the tool family called last', () => {
    const tasks = [create('Order form', '1'), update('1', { status: 'completed' })];
    const todos = todoWrite([{ content: 'Settings page', status: 'in_progress' }]);

    expect(readTaskProgress([...tasks, todos])).toMatchObject({ total: 1, current: 'Settings page' });
    expect(readTaskProgress([todos, ...tasks])).toMatchObject({ done: 1, total: 1, items: [{ label: 'Order form' }] });
  });

  it('reads the task calls the transcript reader collects', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rollcall-tasks-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'session.jsonl');
    const answer = (toolUseId: string, content: string, when: number): object => {
      const entry = toolResult(toolUseId, when) as { message: { content: Record<string, unknown>[] } };
      return { ...entry, message: { ...entry.message, content: [{ ...entry.message.content[0], content }] } };
    };
    const entries = [
      assistantToolUse('m1', 'tu1', 'TaskCreate', { subject: 'Order form', description: 'Order form' }, at(1)),
      answer('tu1', 'Task #1 created successfully: Order form', at(2)),
      assistantToolUse('m2', 'tu2', 'TaskCreate', { subject: 'Settings page', description: 'Settings page' }, at(3)),
      answer('tu2', 'Task #2 created successfully: Settings page', at(4)),
      assistantToolUse('m3', 'tu3', 'TaskUpdate', { taskId: '1', status: 'completed' }, at(5)),
      answer('tu3', 'Updated task #1 status', at(6)),
      assistantToolUse('m4', 'tu4', 'TaskUpdate', { taskId: '2', status: 'in_progress' }, at(7)),
    ];
    await writeFile(path, entries.map((e) => JSON.stringify(e) + '\n').join(''), 'utf8');

    const summary = await new TranscriptReader(path).refresh();

    expect(readTaskProgress(summary.taskCalls)).toEqual({
      done: 1, total: 2, current: 'Settings page',
      items: [{ label: 'Order form', status: 'done' }, { label: 'Settings page', status: 'inProgress' }],
    });
  });
});
