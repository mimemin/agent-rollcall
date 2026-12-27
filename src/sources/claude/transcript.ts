// Reads a session transcript, `<claudeHome>/projects/<slug>/<sessionId>.jsonl`, incrementally.
// Undocumented format (see docs/design/claude-code-internals.md): a missing or wrong-typed field
// is left unknown, and a malformed line or an unknown entry type is skipped. Nothing here throws.
//
// Two halves: `TranscriptAccumulator` folds parsed entries into a summary (pure, no I/O), and
// `TranscriptReader` feeds it the lines appended to the file since the last call.
import { clampStart, clampText, stripControl } from '../../model/format';
import { zeroTokens, type BackgroundJob, type JobStatus, type TokenTotals } from '../../model/sessionRecord';
import { JsonlReader } from '../jsonlReader';

export const MAX_LAST_TEXT = 4000;
const MAX_ACTIVITY = 80;

/** The task-tool names of the internals note's "Task list" section. Calls are interpreted in Task 5. */
export const TASK_TOOL_NAMES: readonly string[] = ['TaskCreate', 'TaskUpdate', 'TodoWrite'];
const TASK_TOOLS: ReadonlySet<string> = new Set(TASK_TOOL_NAMES);

/** The tool names that start a subagent (`Agent`, and `Task` in older versions). */
export const AGENT_TOOL_NAMES: readonly string[] = ['Agent', 'Task'];

const ENDED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'stop_sequence']);
/** The entry types `TranscriptAccumulator.add` reads; every other type is skipped (`scripts/check-formats.mjs` lists them). */
export const KNOWN_ENTRY_TYPES: readonly string[] = [
  'ai-title', 'api-request', 'assistant', 'attachment', 'user', 'queue-operation', 'worktree-state',
];
/** The model Claude Code names on an answer it made up itself (an API error, an interrupted turn): not a model. */
const MADE_UP_MODEL = /^<.*>$/;

/** At most this many background commands are held per session; ended ones are dropped first. */
export const MAX_JOBS = 30;
/** The tool a session stops its background work with; its answer names the task in `toolUseResult.task_id`. */
const STOP_TOOL = 'TaskStop';
/** The tool that sends a subagent a message; its answer names a subagent it woke in `toolUseResult.resumedAgentId`. */
const MESSAGE_TOOL = 'SendMessage';
/** What the note of a stopped subagent says when work it started runs on (see the internals note). */
const STILL_WORKING_NOTE = 'background work of its own still running';
/** The other notes seen (2.1.325): done, and not finished by an earlier process. A note that is none of the three is reported. */
const KNOWN_AGENT_NOTES: readonly string[] = [STILL_WORKING_NOTE, 'no live background children', 'No completion record was found'];
/** A subagent id as its file name carries it. */
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** How the text that reports the end of background work begins (see the internals note). */
const NOTIFICATION_OPEN = '<task-notification>';
const SUMMARY_CLOSE = '</summary>';
/** The status words that end a background command. Any other word ends it as stopped. */
const ENDED_STATUS: ReadonlyMap<string, JobStatus> = new Map([
  ['completed', 'done'], ['failed', 'failed'], ['stopped', 'stopped'], ['killed', 'stopped'],
]);
/** The `system` entry that marks a compaction, and the attachment that then lists each piece of background work. */
const COMPACT_BOUNDARY = 'compact_boundary';
const TASK_STATUS = 'task_status';
/** The status word of listed work that still runs. */
const RUNNING_STATUS = 'running';
/** Every other free-text field that leaves the reader is cut to this many characters. */
const MAX_FIELD = 200;
/** A folder path that is compared with other paths, so not cut at `MAX_FIELD`. */
const MAX_PATH = 1024;

/**
 * One raw task-tool call, interpreted in Task 5. `resultText` and `isError` appear once the
 * matching `tool_result` has been read; a `TaskCreate`'s task id is only in that text.
 */
export interface TaskCall {
  tool: string; toolUseId: string; input: unknown; at?: number;
  resultText?: string; isError?: boolean;
}

export interface TranscriptSummary {
  title?: string; branch?: string; cwd?: string; model?: string; effort?: string;
  /** The folder the session was started in, while it works in a git worktree it has moved into. */
  originCwd?: string;
  tokens: TokenTotals; contextSize?: number;
  lastText?: string; lastTextAt?: number; lastAssistantAt?: number; lastEntryAt?: number;
  activity?: string;
  turnEnded: boolean;
  /** The user stopped the last turn (Esc): it is not over, but nothing was cut off. Left out otherwise. */
  stoppedByUser?: true;
  pendingTool?: { id: string; name: string; label: string };
  taskCalls: TaskCall[];
  /**
   * Background commands in start order: the running ones, and those that ended since the user's last
   * prompt. Left out when there are none.
   */
  jobs?: BackgroundJob[];
  /**
   * Subagents the session will hear from again though their own files may say finished: one that stopped
   * while work it started runs on, and one a message woke. `since` is when that became known. Left out when none.
   */
  agentsAtWork?: { id: string; since?: number }[];
  /** The newest Claude Code version that wrote an entry. */
  version?: string;
  /** The kinds of shape the entries were expected to have and did not (`formatNotes.ts`), each once. Left out when none. */
  formatNotes?: string[];
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (o: Json, key: string): string | undefined => {
  const v = o[key];
  return typeof v === 'string' ? v : undefined;
};
const count = (o: Json, key: string): number => {
  const v = o[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
};
const timestampOf = (entry: Json): number | undefined => {
  const raw = str(entry, 'timestamp');
  const ms = raw === undefined ? NaN : Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
};

/** A string field without control characters, at most `MAX_FIELD` characters. */
const bounded = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : clampStart(stripControl(text), MAX_FIELD);

/** The text of a `tool_result` block's `content`: a string, or the `text` blocks of an array. */
function resultTextOf(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const texts = content.flatMap((b) => (isObject(b) && b.type === 'text' && typeof b.text === 'string' ? [b.text] : []));
  return texts.length > 0 ? texts.join('\n') : undefined;
}

/** The trimmed text between `<name>` and `</name>` in `text`, or undefined when either is missing. */
function tagText(text: string, name: string): string | undefined {
  const open = `<${name}>`;
  const start = text.indexOf(open);
  const end = start === -1 ? -1 : text.indexOf(`</${name}>`, start + open.length);
  return end === -1 ? undefined : text.slice(start + open.length, end).trim();
}

/** The text of every `<task-id>` tag in `text`. */
function taskIdsOf(text: string): string[] {
  return text.split('<task-id>').slice(1).flatMap((part) => {
    const end = part.indexOf('</task-id>');
    return end === -1 ? [] : [part.slice(0, end).trim()];
  });
}

/**
 * Whether an answer that describes its result (`toolUseResult`, which a subagent's own transcript never carries)
 * leaves out the background task id. Nothing can be told from an answer without that description.
 */
const lacksTaskId = (result: unknown): boolean => isObject(result) && typeof result.backgroundTaskId !== 'string';

/** Whether `text` is a notification Claude Code wrote, not a prompt that merely quotes one. */
const isNotification = (text: string): boolean => text.trimStart().startsWith(NOTIFICATION_OPEN);

const isToolResult = (block: unknown): block is Json => isObject(block) && block.type === 'tool_result';

/** `"<tool>: <first string value of the input, one line, at most 80 chars>"`, or `"<tool>"`. `tool` is already bounded. */
function activityLabel(tool: string, input: unknown): string {
  if (isObject(input)) {
    for (const value of Object.values(input)) {
      if (typeof value !== 'string') continue;
      const first = value.split(/\r?\n/).map((l) => stripControl(l.replace(/\t/g, ' ')).trim()).find((l) => l !== '');
      if (first !== undefined) return clampStart(`${tool}: ${first}`, MAX_ACTIVITY);
    }
  }
  return clampStart(tool, MAX_ACTIVITY);
}

/**
 * Whether a `user` entry carries more than tool results. `isMeta` entries, written by Claude Code
 * itself (caveats, command output, injected wake-ups), count too: any of them starts a new turn, so
 * an ended turn is over (`turnEnded` matters only while the session is busy).
 */
/** The marker Claude Code writes as the user's entry when the user stops a turn: `[Request interrupted by user…]`. */
const USER_STOP = /^\[Request interrupted by user[^\]]*\]$/;

function isUserStop(message: Json): boolean {
  const content = message.content;
  const texts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.flatMap((block) => (isObject(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])) : [];
  return texts.length > 0 && texts.every((text) => USER_STOP.test(text.trim()));
}

function hasPromptContent(message: Json): boolean {
  const content = message.content;
  if (typeof content === 'string') return content.trim() !== '';
  if (!Array.isArray(content)) return false;
  return content.some((block) => isObject(block) && (
    (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') || block.type === 'image'
  ));
}

/** Folds transcript entries, in file order, into a `TranscriptSummary`. */
export class TranscriptAccumulator {
  private title?: string;
  private branch?: string;
  private cwd?: string;
  private originCwd?: string;
  private model?: string;
  private effort?: string;
  private readonly tokens = zeroTokens();
  private readonly countedMessages = new Set<string>();
  private contextSize?: number;
  private lastText?: string;
  private lastTextAt?: number;
  private lastAssistantAt?: number;
  private lastEntryAt?: number;
  private activity?: string;
  private lastAssistantEnded = false;
  private promptSinceAssistant = false;
  private stoppedByUser = false;
  /** Tool calls without a result yet, in call order. */
  private readonly unanswered = new Map<string, { id: string; name: string; label: string }>();
  private taskCalls: TaskCall[] = [];
  /** Task calls whose `tool_result` has not been read yet, by `tool_use` id. */
  private readonly taskCallsAwaitingResult = new Map<string, TaskCall>();
  /** What each unanswered call says it does (`input.description`), by `tool_use` id. */
  private readonly descriptions = new Map<string, string>();
  /** Background commands by the `tool_use` id that started them, in start order; `taskId` is Claude Code's own id for the command. */
  private readonly jobs = new Map<string, { taskId: string; job: BackgroundJob }>();
  private version?: string;
  /** The kinds of shape not met, in the order first seen. */
  private readonly unknownShapes = new Set<string>();
  /** Calls made with `run_in_background`, whose answer must carry a task id. */
  private readonly backgroundAsked = new Set<string>();
  /** The task ids listed since the last compaction, while that list is still open (until the next answer). */
  private restated?: Set<string>;
  /** The commands, by `tool_use` id, that ran when that compaction began. */
  private heldAtCompaction: string[] = [];
  /** Subagents at work (`TranscriptSummary.agentsAtWork`) by id, oldest first, with when that became known. */
  private readonly agentsAtWork = new Map<string, number | undefined>();

  /** Takes one parsed line. Anything that is not a known, well-formed entry is ignored. */
  add(entry: unknown): void {
    if (!isObject(entry)) return;
    const at = timestampOf(entry);
    if (at !== undefined) this.lastEntryAt = at;
    this.version = bounded(str(entry, 'version')) ?? this.version;

    switch (entry.type) {
      case 'ai-title': {
        this.title = bounded(str(entry, 'aiTitle')) ?? this.title;
        return;
      }
      case 'assistant':
        this.addAssistant(entry, at);
        return;
      case 'api-request': {
        // Written as a request is sent, before its answer: a model switch shows here first, mid-turn included.
        const params = entry.params;
        if (!isObject(params)) return;
        const config = params.output_config;
        this.setModel(str(params, 'model'), isObject(config) ? str(config, 'effort') : undefined);
        return;
      }
      case 'system':
        // A compaction: the entries up to the next answer restate what the session knows, its running work included.
        if (entry.subtype === COMPACT_BOUNDARY) {
          this.restated = new Set();
          this.heldAtCompaction = [...this.jobs].flatMap(([id, held]) => (held.job.status === 'running' ? [id] : []));
        }
        return;
      case 'attachment': {
        // `/model` leaves the model it switched to, with the next prompt.
        const attachment = entry.attachment;
        if (isObject(attachment) && attachment.type === TASK_STATUS) this.readTaskStatus(attachment, at);
        if (isObject(attachment) && attachment.type === 'model' && isObject(attachment.identity)) {
          this.setModel(str(attachment.identity, 'modelId'), undefined);
        }
        return;
      }
      case 'user':
        this.addUser(entry, at);
        return;
      case 'queue-operation':
        // Written when background work ends; the same text is delivered to the session later.
        if (entry.operation === 'enqueue' && typeof entry.content === 'string' && isNotification(entry.content)) {
          this.endJobs(entry.content, at);
          // Only here: the delivered copy can arrive after a newer notification was queued.
          this.readAgentNotes(entry.content, at);
        }
        return;
      case 'worktree-state': {
        // Written again at every change: the session entered a git worktree (an object naming the folder it
        // came from) or left it (null). An entry that names no such folder leaves it unknown.
        const worktree = entry.worktreeSession;
        const origin = isObject(worktree) ? str(worktree, 'originalCwd') : undefined;
        if (origin === undefined && worktree !== null && worktree !== undefined) this.unknownShapes.add('worktree-state');
        this.originCwd = origin === undefined ? undefined : clampStart(stripControl(origin), MAX_PATH);
        return;
      }
      default:
        // Includes `api-request-blob`, whose copies of tool_use blocks must not be counted.
        return;
    }
  }

  /**
   * The model and effort of the latest entry that names them: an answer, a request, or the record of a switch. A
   * made-up answer's placeholder changes neither; an entry that names no effort keeps the one known.
   */
  private setModel(model: string | undefined, effort: string | undefined): void {
    if (model !== undefined && MADE_UP_MODEL.test(model)) return;
    this.model = bounded(model) ?? this.model;
    this.effort = bounded(effort) ?? this.effort;
  }

  private addAssistant(entry: Json, at: number | undefined): void {
    const message = entry.message;
    if (!isObject(message)) return;
    if (at !== undefined) this.lastAssistantAt = at;
    this.dropUnrestatedJobs();

    this.setModel(str(message, 'model'), str(entry, 'effort'));
    this.branch = bounded(str(entry, 'gitBranch')) ?? this.branch;
    this.cwd = bounded(str(entry, 'cwd')) ?? this.cwd;

    const stopReason = str(message, 'stop_reason');
    this.lastAssistantEnded = stopReason !== undefined && ENDED_STOP_REASONS.has(stopReason);
    this.promptSinceAssistant = false;
    this.stoppedByUser = false;

    const usage = message.usage;
    if (isObject(usage)) {
      const input = count(usage, 'input_tokens');
      const cacheRead = count(usage, 'cache_read_input_tokens');
      const cacheWrite = count(usage, 'cache_creation_input_tokens');
      // A usage without a numeric input count says nothing about the context.
      if (typeof usage.input_tokens === 'number') this.contextSize = input + cacheRead + cacheWrite;
      // One response is written as one entry per content block, each with the same usage.
      const id = str(message, 'id');
      if (id === undefined || !this.countedMessages.has(id)) {
        if (id !== undefined) this.countedMessages.add(id);
        this.tokens.input += input;
        this.tokens.output += count(usage, 'output_tokens');
        this.tokens.cacheRead += cacheRead;
        this.tokens.cacheWrite += cacheWrite;
      }
    }

    if (!Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (!isObject(block)) continue;
      if (block.type === 'text') {
        const text = str(block, 'text');
        if (text === undefined || text.trim() === '') continue;
        this.lastText = clampText(text, MAX_LAST_TEXT);
        this.lastTextAt = at;
      } else if (block.type === 'tool_use') {
        this.addToolUse(block, at);
      }
    }
  }

  private addToolUse(block: Json, at: number | undefined): void {
    const rawName = str(block, 'name');
    const name = bounded(rawName);
    if (rawName === undefined || name === undefined) return;
    const label = activityLabel(name, block.input);
    this.activity = label;
    const id = str(block, 'id');
    if (id === undefined) return;
    this.unanswered.delete(id); // a repeated id moves to the end
    this.unanswered.set(id, { id, name, label });
    if (isObject(block.input) && block.input.run_in_background === true) this.backgroundAsked.add(id);
    const description = isObject(block.input) ? bounded(str(block.input, 'description')) : undefined;
    if (description === undefined || description.trim() === '') this.descriptions.delete(id);
    else this.descriptions.set(id, description);
    if (TASK_TOOLS.has(rawName)) this.addTaskCall({ tool: rawName, toolUseId: id, input: block.input, at });
  }

  private addTaskCall(call: TaskCall): void {
    if (call.at === undefined) delete call.at;
    // Each TodoWrite call resends the whole list, so only the latest one matters.
    if (call.tool === 'TodoWrite') {
      for (const old of this.taskCalls) {
        if (old.tool === 'TodoWrite') this.taskCallsAwaitingResult.delete(old.toolUseId);
      }
      this.taskCalls = this.taskCalls.filter((old) => old.tool !== 'TodoWrite');
    }
    this.taskCalls.push(call);
    this.taskCallsAwaitingResult.set(call.toolUseId, call);
  }

  private addUser(entry: Json, at: number | undefined): void {
    const message = entry.message;
    if (!isObject(message)) return;
    const content = message.content;
    const prompt = hasPromptContent(message);
    if (prompt) this.promptSinceAssistant = true;
    // What Claude Code writes when the user stops a turn; any other prompt starts a new one.
    if (prompt) this.stoppedByUser = isUserStop(message);
    const results = Array.isArray(content) ? content.filter(isToolResult) : [];
    if (typeof content === 'string' && isNotification(content)) this.endJobs(content, at);
    // Ended commands are the results of the last request: the user's next prompt starts a new one.
    else if (prompt && entry.isMeta !== true && results.length === 0) this.forgetEndedJobs();
    for (const block of results) {
      const id = str(block, 'tool_use_id');
      if (id === undefined) continue;
      // `toolUseResult` describes the entry's one result; beside several results it says nothing about each.
      if (results.length === 1 && block.is_error !== true) {
        const tool = this.unanswered.get(id)?.name;
        this.startJob(id, tool, this.descriptions.get(id), entry.toolUseResult, at);
        if (tool === STOP_TOOL) this.stopJob(entry.toolUseResult, at);
        if (tool === MESSAGE_TOOL) this.agentWoken(entry.toolUseResult, at);
        // Answered without the id that reports the command's end (every call seen so far had one).
        if (this.backgroundAsked.has(id) && lacksTaskId(entry.toolUseResult)) this.unknownShapes.add('background-start');
      }
      this.backgroundAsked.delete(id);
      this.descriptions.delete(id);
      this.unanswered.delete(id);
      const call = this.taskCallsAwaitingResult.get(id);
      if (call === undefined) continue;
      this.taskCallsAwaitingResult.delete(id);
      const text = resultTextOf(block.content);
      if (text !== undefined) call.resultText = clampStart(stripControl(text), MAX_FIELD);
      call.isError = block.is_error === true;
    }
  }

  /** A call answered with a background task id started a command that runs on after the answer. */
  private startJob(id: string, tool: string | undefined, label: string | undefined, result: unknown, at: number | undefined): void {
    const taskId = isObject(result) ? result.backgroundTaskId : undefined;
    if (typeof taskId !== 'string') return;
    // Subagents are counted from their own files (`subagents.ts`).
    if (tool !== undefined && AGENT_TOOL_NAMES.includes(tool)) return;
    const job: BackgroundJob = { status: 'running' };
    if (label !== undefined) job.label = label;
    if (at !== undefined) job.startedAt = at;
    this.jobs.delete(id);
    this.jobs.set(id, { taskId, job });
    while (this.jobs.size > MAX_JOBS) {
      let drop: string | undefined;
      for (const [key, held] of this.jobs) {
        drop ??= key;
        if (held.job.status === 'running') continue;
        drop = key;
        break;
      }
      if (drop === undefined) break;
      this.jobs.delete(drop);
    }
  }

  /** Ends the running commands that the notifications in `text` name. A command ends once. */
  private endJobs(text: string, at: number | undefined): void {
    for (const part of text.split(NOTIFICATION_OPEN).slice(1)) {
      // The ids and the status come before the summary, which is free text and may quote anything.
      const head = part.split('<summary>')[0] ?? '';
      const id = tagText(head, 'tool-use-id');
      const word = tagText(head, 'status');
      // No status: an event of something that still runs (a monitor line), not its end.
      if (word === undefined || word === '') continue;
      // A notification that names no call is the one a new process writes for the commands the process before it
      // left without an end: it lists their task ids, one tag each.
      const ended = id !== undefined ? [this.jobs.get(id)?.job] : this.jobsOfTasks(taskIdsOf(head));
      for (const job of ended) {
        if (job === undefined || job.status !== 'running') continue;
        job.status = ENDED_STATUS.get(word) ?? 'stopped';
        if (at !== undefined) job.endedAt = at;
      }
    }
  }

  private jobsOfTasks(taskIds: string[]): BackgroundJob[] {
    return [...this.jobs.values()].flatMap((held) => (taskIds.includes(held.taskId) ? [held.job] : []));
  }

  /** One line of the list of background work written after a compaction: a task that still runs, or how it ended. */
  private readTaskStatus(attachment: Json, at: number | undefined): void {
    const taskId = str(attachment, 'taskId');
    const word = str(attachment, 'status');
    if (this.restated === undefined || taskId === undefined || word === undefined) return;
    this.restated.add(taskId);
    if (word === RUNNING_STATUS) return;
    for (const job of this.jobsOfTasks([taskId])) {
      if (job.status !== 'running') continue;
      job.status = ENDED_STATUS.get(word) ?? 'stopped';
      if (at !== undefined) job.endedAt = at;
    }
  }

  /**
   * The first answer after a compaction closes the list. A command that ran when the compaction began and is not
   * on it ended without a record (stopped from the task list, a monitor that timed out): it is dropped, because
   * neither how nor when it ended is known.
   */
  private dropUnrestatedJobs(): void {
    if (this.restated === undefined) return;
    for (const id of this.heldAtCompaction) {
      const held = this.jobs.get(id);
      if (held !== undefined && held.job.status === 'running' && !this.restated.has(held.taskId)) this.jobs.delete(id);
    }
    this.restated = undefined;
    this.heldAtCompaction = [];
  }

  private setAgentAtWork(id: string, at: number | undefined): void {
    if (!AGENT_ID.test(id)) return;
    this.agentsAtWork.delete(id);
    this.agentsAtWork.set(id, at);
    for (const oldest of this.agentsAtWork.keys()) {
      if (this.agentsAtWork.size <= MAX_JOBS) break;
      this.agentsAtWork.delete(oldest);
    }
  }

  /**
   * A stopped subagent's notification says whether work of its own runs on. The fields come in a fixed order:
   * ids and status, the summary, the note, then the report. Summary and report are free text and may quote
   * anything, so the note counts only right after the summary's end.
   */
  private readAgentNotes(text: string, at: number | undefined): void {
    for (const part of text.split(NOTIFICATION_OPEN).slice(1)) {
      const head = part.split('<summary>')[0] ?? '';
      const id = tagText(head, 'task-id');
      if (id === undefined || !tagText(head, 'status')) continue;
      const close = part.indexOf(SUMMARY_CLOSE);
      const rest = close === -1 ? '' : part.slice(close + SUMMARY_CLOSE.length).trimStart();
      const note = rest.startsWith('<note>') ? tagText(rest, 'note') : undefined;
      if (note?.includes(STILL_WORKING_NOTE) === true) {
        this.setAgentAtWork(id, at);
        continue;
      }
      // A command's notification has no note. A subagent's that reads as none of the known sentences counts as
      // done, as before, and is reported: the session may then read Idle while the subagent is not done.
      if (note !== undefined && !KNOWN_AGENT_NOTES.some((known) => note.includes(known))) this.unknownShapes.add('agent-note');
      this.agentsAtWork.delete(id);
    }
  }

  /** A subagent woken by a message works until its next notification, whatever its meta file said last. */
  private agentWoken(result: unknown, at: number | undefined): void {
    const id = isObject(result) ? result.resumedAgentId : undefined;
    if (typeof id === 'string') this.setAgentAtWork(id, at);
  }

  /** A command the session stops itself sends no notification (seen in 2.1.322): the answer to the stop call ends it. */
  private stopJob(result: unknown, at: number | undefined): void {
    const taskId = isObject(result) ? result.task_id : undefined;
    if (typeof taskId !== 'string') return;
    this.agentsAtWork.delete(taskId);
    for (const held of this.jobs.values()) {
      if (held.taskId !== taskId || held.job.status !== 'running') continue;
      held.job.status = 'stopped';
      if (at !== undefined) held.job.endedAt = at;
    }
  }

  private forgetEndedJobs(): void {
    for (const [id, held] of this.jobs) {
      if (held.job.status !== 'running') this.jobs.delete(id);
    }
  }

  summary(): TranscriptSummary {
    let pendingTool: TranscriptSummary['pendingTool'];
    for (const call of this.unanswered.values()) pendingTool = call;
    const summary: TranscriptSummary = {
      title: this.title, branch: this.branch, cwd: this.cwd, model: this.model, effort: this.effort,
      originCwd: this.originCwd,
      tokens: { ...this.tokens }, contextSize: this.contextSize,
      lastText: this.lastText, lastTextAt: this.lastTextAt,
      lastAssistantAt: this.lastAssistantAt, lastEntryAt: this.lastEntryAt,
      activity: this.activity,
      turnEnded: this.lastAssistantEnded && !this.promptSinceAssistant,
      stoppedByUser: this.stoppedByUser || undefined,
      pendingTool: pendingTool && { ...pendingTool },
      // Copies: a call's result is filled in later and must not change a summary already handed out.
      taskCalls: this.taskCalls.map((call) => ({ ...call })),
      jobs: this.jobs.size === 0 ? undefined : [...this.jobs.values()].map((held) => ({ ...held.job })),
      agentsAtWork: this.agentsAtWork.size === 0 ? undefined
        : [...this.agentsAtWork].map(([id, since]) => (since === undefined ? { id } : { id, since })),
      version: this.version,
      formatNotes: this.unknownShapes.size === 0 ? undefined : [...this.unknownShapes],
    };
    for (const key of Object.keys(summary) as (keyof TranscriptSummary)[]) {
      if (summary[key] === undefined) delete summary[key];
    }
    return summary;
  }
}

/**
 * Reads one transcript file. Each `refresh()` reads only the bytes appended since the previous
 * call (see `JsonlReader`).
 */
export class TranscriptReader extends JsonlReader<TranscriptSummary> {
  constructor(path: string) {
    super(path, () => new TranscriptAccumulator());
  }
}
