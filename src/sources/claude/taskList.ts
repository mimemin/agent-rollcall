// Turns the task-tool calls the transcript reader collects into exact progress. Shapes and
// statuses are the ones the "Task list" section of docs/design/claude-code-internals.md
// records; a call that does not match them is skipped, and no usable list means no progress.
import { clampStart, stripControl } from '../../model/format';
import type { Progress, TaskStatus } from '../../model/sessionRecord';
import { TASK_TOOL_NAMES, type TaskCall } from './transcript';

const MAX_LABEL = 200;
/** The id Claude Code assigns a new task appears only in the create call's result text. */
const CREATED = /^Task #(\S+) created successfully/;

/** A Map, not an object literal: an inherited key such as `constructor` must not read as a status. */
const STATUSES: ReadonlyMap<string, TaskStatus> = new Map([
  ['pending', 'pending'], ['in_progress', 'inProgress'], ['completed', 'done'],
]);
/** `TaskUpdate` only: the task leaves the list. */
const DELETED = 'deleted';

type Json = Record<string, unknown>;
type Item = Progress['items'][number];

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasResult = (call: TaskCall): boolean => call.resultText !== undefined || call.isError !== undefined;

/** A one-line label without control characters, at most 200 characters; undefined when blank or not a string. */
function labelOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const label = stripControl(value).replace(/[\t\n]+/g, ' ').trim();
  return label === '' ? undefined : clampStart(label, MAX_LABEL);
}

/** One call per tool-use id, at the position of its first copy; a copy that has a result wins. */
function uniqueCalls(calls: TaskCall[]): TaskCall[] {
  const byId = new Map<string, TaskCall>();
  for (const call of calls) {
    const seen = byId.get(call.toolUseId);
    if (seen === undefined || (!hasResult(seen) && hasResult(call))) byId.set(call.toolUseId, call);
  }
  return [...byId.values()];
}

/** The list a `TodoWrite` call sends; undefined when the call failed or its input is not the recorded shape. */
function todoList(call: TaskCall): Item[] | undefined {
  if (call.isError === true || !isObject(call.input) || !Array.isArray(call.input.todos)) return undefined;
  return call.input.todos.flatMap((todo): Item[] => {
    if (!isObject(todo)) return [];
    const label = labelOf(todo.content);
    const status = typeof todo.status === 'string' ? STATUSES.get(todo.status) : undefined;
    return label === undefined || status === undefined ? [] : [{ label, status }];
  });
}

/** The list `TaskCreate` / `TaskUpdate` calls build, in creation order. */
function taskList(calls: TaskCall[]): Item[] {
  const items: Item[] = [];
  const byId = new Map<string, Item>();
  for (const call of calls) {
    if (call.isError === true || !isObject(call.input)) continue;
    const input = call.input;
    if (call.tool === 'TaskCreate') {
      const label = labelOf(input.subject);
      if (label === undefined) continue;
      const item: Item = { label, status: 'pending' };
      items.push(item);
      const id = call.resultText === undefined ? undefined : CREATED.exec(call.resultText)?.[1];
      if (id === undefined) continue;
      // A list that was reset hands out its ids again: the newer task replaces the older one.
      const older = byId.get(id);
      if (older !== undefined) items.splice(items.indexOf(older), 1);
      byId.set(id, item);
    } else if (call.tool === 'TaskUpdate') {
      if (typeof input.taskId !== 'string') continue;
      const item = byId.get(input.taskId);
      if (item === undefined) continue;
      const deleted = input.status === DELETED;
      const status = typeof input.status === 'string' ? STATUSES.get(input.status) : undefined;
      if (input.status !== undefined && !deleted && status === undefined) continue;
      const label = input.subject === undefined ? item.label : labelOf(input.subject);
      if (label === undefined) continue;
      if (deleted) {
        items.splice(items.indexOf(item), 1);
        byId.delete(input.taskId);
        continue;
      }
      item.label = label;
      if (status !== undefined) item.status = status;
    }
  }
  return items;
}

/**
 * Progress from the task calls of one transcript, or undefined when there is no usable task list.
 * When both tool families appear, the list of the family called last is the current one.
 */
export function readTaskProgress(calls: TaskCall[]): Progress | undefined {
  const unique = uniqueCalls(calls).filter((call) => TASK_TOOL_NAMES.includes(call.tool));
  const last = unique.at(-1);
  if (last === undefined) return undefined;
  const items = last.tool === 'TodoWrite'
    ? todoList(last)
    : taskList(unique.filter((call) => call.tool !== 'TodoWrite'));
  if (items === undefined || items.length === 0) return undefined;

  const progress: Progress = { done: items.filter((item) => item.status === 'done').length, total: items.length, items };
  const current = items.find((item) => item.status === 'inProgress')?.label;
  if (current !== undefined) progress.current = current;
  return progress;
}
