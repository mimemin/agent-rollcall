// A synthetic Claude home for tests: registry files, transcripts and subagent files in
// the layout described in docs/design/claude-code-internals.md (observed in Claude Code
// 2.1.319 / 2.1.322). All content is invented; nothing here comes from a real session.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeSession {
  pid: number; sessionId: string; name?: string; cwd?: string;
  status?: 'busy' | 'idle' | 'waiting'; waitingFor?: string;
  kind?: string; entrypoint?: string; startedAt?: number; statusUpdatedAt?: number;
  /** Transcript entries. Omitted = an empty transcript file; null = no transcript file. */
  transcript?: object[] | null;
  /**
   * Subagent transcripts and meta files. `finished: true` writes `"finished": true`;
   * `finished: false` writes no `finished` key, as real meta files of running subagents do.
   */
  subagents?: { id: string; finished: boolean; background: boolean; entries: object[] }[];
}

export interface AssistantOpts {
  stopReason?: 'end_turn' | 'tool_use' | 'stop_sequence';
  model?: string;
  effort?: string;
  branch?: string;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

const DEFAULT_CWD = String.raw`C:\work\webshop`;
const DEFAULT_BRANCH = 'main';
const DEFAULT_MODEL = 'claude-sonnet-4-6';
const DEFAULT_EFFORT = 'high';
const VERSION = '2.1.322';
/** 2026-11-11T09:00:00Z, the invented start time of every fake session. */
const DEFAULT_STARTED_AT = Date.UTC(2026, 10, 11, 9, 0, 0);

/** The project folder name Claude Code derives from a working folder. */
function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, '-');
}

let uuidCounter = 0;
const nextUuid = (): string => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`;
const iso = (at: number): string => new Date(at).toISOString();

/** Fields every `user` and `assistant` entry carries. */
function envelope(at: number, branch = DEFAULT_BRANCH): Record<string, unknown> {
  return {
    parentUuid: null, isSidechain: false, uuid: nextUuid(), timestamp: iso(at),
    userType: 'external', entrypoint: 'claude-vscode', cwd: DEFAULT_CWD, version: VERSION, gitBranch: branch,
  };
}

export function aiTitle(sessionId: string, title: string): object {
  return { type: 'ai-title', aiTitle: title, sessionId };
}

/**
 * The entry Claude Code writes when a session enters a git worktree (`worktreePath`, started in
 * `originalCwd`) or leaves it (`worktreePath` null).
 */
export function worktreeState(sessionId: string, worktreePath: string | null, originalCwd: string = DEFAULT_CWD): object {
  const worktreeSession = worktreePath === null ? null : {
    originalCwd, preEnterOriginalCwd: originalCwd, worktreePath, worktreeName: 'fix-cart',
    worktreeBranch: 'fix/cart-total', sessionId, enteredExisting: true, extensionRoot: originalCwd,
  };
  return { type: 'worktree-state', worktreeSession, sessionId };
}

export function userPrompt(text: string, at: number): object {
  return {
    type: 'user', ...envelope(at), permissionMode: 'default',
    message: { role: 'user', content: text },
  };
}

/** What Claude Code writes when the user stops a turn (Esc), or a tool call with `forToolUse`. */
export function userStopped(at: number, forToolUse = false): object {
  return {
    type: 'user', ...envelope(at),
    message: { role: 'user', content: [{ type: 'text', text: forToolUse ? '[Request interrupted by user for tool use]' : '[Request interrupted by user]' }] },
  };
}

export function toolResult(toolUseId: string, at: number): object {
  return {
    type: 'user', ...envelope(at),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }] },
    toolUseResult: 'ok',
  };
}

function assistant(messageId: string, block: object, at: number, stopReason: string, opts: AssistantOpts): object {
  const usage = opts.usage ?? { input: 3, output: 10, cacheRead: 0, cacheWrite: 0 };
  return {
    type: 'assistant', ...envelope(at, opts.branch), effort: opts.effort ?? DEFAULT_EFFORT,
    message: {
      id: messageId, type: 'message', role: 'assistant', model: opts.model ?? DEFAULT_MODEL,
      content: [block], stop_reason: opts.stopReason ?? stopReason, stop_sequence: null,
      usage: {
        input_tokens: usage.input, output_tokens: usage.output,
        cache_creation_input_tokens: usage.cacheWrite, cache_read_input_tokens: usage.cacheRead,
      },
    },
  };
}

/** One `text` block of an API response. Several entries may share `messageId`, as in real transcripts. */
export function assistantText(messageId: string, text: string, at: number, opts: AssistantOpts = {}): object {
  return assistant(messageId, { type: 'text', text }, at, 'end_turn', opts);
}

/** One `tool_use` block of an API response. */
export function assistantToolUse(
  messageId: string, toolUseId: string, tool: string, input: object, at: number, opts: AssistantOpts = {},
): object {
  return assistant(messageId, { type: 'tool_use', id: toolUseId, name: tool, input }, at, 'tool_use', opts);
}

const jsonl = (entries: object[]): string => entries.map((e) => JSON.stringify(e) + '\n').join('');

/** Writes the given sessions into a new folder under the system temp directory. */
export async function makeClaudeHome(sessions: FakeSession[]): Promise<{ home: string; cleanup(): Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'rollcall-home-'));
  await mkdir(join(home, 'sessions'), { recursive: true });

  for (const s of sessions) {
    const cwd = s.cwd ?? DEFAULT_CWD;
    const startedAt = s.startedAt ?? DEFAULT_STARTED_AT;
    const statusUpdatedAt = s.statusUpdatedAt ?? startedAt;
    const registry = {
      pid: s.pid, sessionId: s.sessionId, cwd, startedAt, procStart: String(startedAt), version: VERSION,
      kind: s.kind ?? 'interactive', entrypoint: s.entrypoint ?? 'claude-vscode',
      name: s.name, status: s.status ?? 'idle', waitingFor: s.waitingFor,
      statusUpdatedAt, updatedAt: statusUpdatedAt,
    };
    await writeFile(join(home, 'sessions', `${s.pid}.json`), JSON.stringify(registry), 'utf8');

    const project = join(home, 'projects', projectSlug(cwd));
    await mkdir(project, { recursive: true });
    if (s.transcript !== null) {
      await writeFile(join(project, `${s.sessionId}.jsonl`), jsonl(s.transcript ?? []), 'utf8');
    }

    if (s.subagents?.length) await writeSubagents(join(project, s.sessionId, 'subagents'), s.subagents);
  }

  return { home, cleanup: () => rm(home, { recursive: true, force: true }) };
}

async function writeSubagents(dir: string, subagents: NonNullable<FakeSession['subagents']>): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const a of subagents) {
    await writeFile(join(dir, `agent-${a.id}.jsonl`), jsonl(a.entries), 'utf8');
    // A running subagent's real meta file has no `finished` key at all (2.1.319 / 2.1.322).
    const meta = { ...(a.finished ? { finished: true } : {}), requestShape: a.background ? 'background' : 'foreground' };
    await writeFile(join(dir, `agent-${a.id}.meta.json`), JSON.stringify(meta), 'utf8');
  }
}

/** The text Claude Code queues when background work ends (2.1.322): ids and status first, then a free-text summary. */
export function taskNotification(toolUseId: string, status: string | undefined, taskId = 'b1'): string {
  return [
    '<task-notification>',
    `<task-id>${taskId}</task-id>`,
    `<tool-use-id>${toolUseId}</tool-use-id>`,
    `<output-file>/tmp/webshop/tasks/${taskId}.output</output-file>`,
    ...(status === undefined ? [] : [`<status>${status}</status>`]),
    '<summary>Background command "Build the shop" ended</summary>',
    '</task-notification>',
  ].join('\n');
}

/** The note of a subagent that stopped while work it started runs on (2.1.325). */
export const AGENT_STILL_WORKING_NOTE = 'This agent stopped with background work of its own still running. It may resume on '
  + 'its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.';
/** The note of a subagent that stopped with nothing of its own left (2.1.325). */
export const AGENT_DONE_NOTE = 'A task-notification fires each time this agent stops with no live background children of its '
  + 'own. The user can send it another message and resume it, so the same task-id may notify more than once.';

/** The text queued when a subagent stops (2.1.325): ids, status and summary, then the note, then its free-text report. */
export function agentNotification(agentId: string, note: string, report = 'The cart is reviewed.', summary = 'Agent "Review the cart" completed'): string {
  return [
    '<task-notification>',
    `<task-id>${agentId}</task-id>`,
    `<output-file>/tmp/webshop/tasks/${agentId}.output</output-file>`,
    '<status>completed</status>',
    `<summary>${summary}</summary>`,
    `<note>${note}</note>`,
    `<result>${report}</result>`,
    '<usage><total_tokens>10</total_tokens></usage>',
    '</task-notification>',
  ].join('\n');
}

/** The `queue-operation` entry written when a subagent stops. */
export function agentStopped(sessionId: string, agentId: string, note: string, at: number, report?: string, summary?: string): object {
  return { type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), sessionId, content: agentNotification(agentId, note, report, summary) };
}

/** The answer to a `SendMessage` call that woke the subagent `agentId` (2.1.325). */
export function agentResumed(toolUseId: string, agentId: string, at: number): object {
  return {
    ...(toolResult(toolUseId, at) as Record<string, unknown>),
    toolUseResult: { success: true, message: 'Agent resumed', resumedAgentId: agentId, revivedAgentId: agentId },
  };
}

/** The answer to a command that went to the background: the call returns at once and the command runs on. */
export function backgroundStarted(toolUseId: string, at: number, taskId = 'b1'): object {
  return {
    type: 'user', ...envelope(at),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: `Command running in background with ID: ${taskId}.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId },
  };
}

/** The `queue-operation` entry written when a background command ends. */
export function backgroundEnded(sessionId: string, toolUseId: string, status: string | undefined, at: number, taskId = 'b1'): object {
  return { type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), sessionId, content: taskNotification(toolUseId, status, taskId) };
}

/**
 * The `queue-operation` entry a new process writes for the commands the one before it left without an end
 * (2.1.333): every task id, then a marker that is not a task, and no `tool-use-id`.
 */
export function backgroundOrphaned(sessionId: string, taskIds: string[], at: number): object {
  const content = [
    '<task-notification>',
    ...taskIds.map((id) => `<task-id>${id}</task-id>`),
    '<task-id>__orphan_summary__:shell</task-id>',
    '<status>stopped</status>',
    `<summary>${taskIds.length} background shell command tasks didn't finish before the previous session ended. Task ids: ${taskIds.join(', ')}.</summary>`,
    '<note>No completion record was found for them in the previous session. They have been marked stopped.</note>',
    '</task-notification>',
  ].join('\n');
  return { type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), sessionId, content };
}

/** The entry that marks a compaction: what follows it, up to the next answer, restates what the session knows. */
export function compactBoundary(at: number): object {
  return { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', ...envelope(at) };
}

/** One line of the list of background work written after a compaction (2.1.333): a task and its status. */
export function taskStatus(taskId: string, status: string, at: number, taskType = 'local_bash'): object {
  return {
    type: 'attachment', ...envelope(at),
    attachment: { type: 'task_status', taskId, taskType, description: 'Build the shop', status, deltaSummary: null },
  };
}

/** What Claude Code writes when it sends a request, before the answer: the model and the effort it asked with. */
export function apiRequest(sessionId: string, model: string, effort: string | undefined, at: number): object {
  return {
    type: 'api-request', sessionId, id: nextUuid(), timestamp: iso(at), version: VERSION, querySource: 'sdk',
    params: { model, max_tokens: 64_000, output_config: effort === undefined ? {} : { effort } },
  };
}

/** What `/model` leaves in the transcript once the switch is in effect. */
export function modelSwitch(model: string, at: number): object {
  return {
    type: 'attachment', ...envelope(at),
    attachment: { type: 'model', identity: { modelId: model, marketingName: 'Some Model', knowledgeCutoff: 'June 2026' }, text: 'The model is now Some Model.' },
  };
}
