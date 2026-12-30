// Reads a Codex session file ("rollout"), `<codexHome>/sessions/YYYY/MM/DD/rollout-<time>-<threadId>.jsonl`,
// incrementally. Undocumented format (see docs/design/codex-internals.md): a missing or wrong-typed field is
// left unknown, and a malformed line or an unknown line type is skipped. Nothing here throws.
import { clampStart, clampText, stripControl } from '../../model/format';
import { zeroTokens, type Progress, type TaskStatus, type TokenTotals } from '../../model/sessionRecord';
import { JsonlReader, type LineAccumulator } from '../jsonlReader';

export const MAX_LAST_TEXT = 4000;
const MAX_FIELD = 200;
const MAX_PATH = 1024;
const MAX_ACTIVITY = 80;
const MAX_TITLE = 120;

/** A command Codex started and has not reported the end of. */
export interface PendingCall {
  /** What the card says it is doing, e.g. 'exec: npm test'; undefined when the call could not be read. */
  label?: string;
  /** Codex asked to leave its sandbox for it: the user is asked to approve before it runs. */
  escalated: boolean;
}

export interface RolloutSummary {
  threadId?: string;
  /** `codex-tui` (terminal), `codex_vscode` (the VS Code extension), …: how the session was started. */
  originator?: string;
  /**
   * Set on a thread Codex started itself and the user did not: `agent` for one the model of another thread
   * started to do part of its work, `helper` for any other (the review of a command, say). It has a lock and a
   * session file like a thread the user started.
   */
  child?: 'agent' | 'helper';
  /** The thread that started this one, where the file names it. */
  parentThreadId?: string;
  cwd?: string;
  /** The folder of the newest turn: a thread continued from elsewhere runs there, not in `cwd`. */
  latestCwd?: string;
  branch?: string;
  startedAt?: number;
  model?: string;
  effort?: string;
  /** The start of the first thing the user typed: the title until Codex names the thread. */
  firstUserText?: string;
  /** A turn started and has neither completed nor been stopped. */
  turnRunning: boolean;
  /** When the running turn started, or when the last turn ended. */
  turnChangedAt?: number;
  lastText?: string;
  lastTextAt?: number;
  tokens?: TokenTotals;
  contextSize?: number;
  /** The command running now, the last one Codex started; undefined when none runs. */
  pending?: PendingCall;
  progress?: Progress;
  /** The Codex version that wrote the file (`cli_version`). */
  version?: string;
  /** The kinds of shape the file was expected to have and did not (`formatNotes.ts`). Left out when none. */
  formatNotes?: string[];
}

/** The line types `RolloutAccumulator.add` reads, and the event and item types within them; the rest is skipped. */
export const KNOWN_LINE_TYPES: readonly string[] = ['session_meta', 'turn_context', 'event_msg', 'response_item'];
export const KNOWN_EVENT_TYPES: readonly string[] = ['task_started', 'task_complete', 'turn_aborted', 'token_count'];
export const KNOWN_ITEM_TYPES: readonly string[] = ['message', 'custom_tool_call', 'function_call', 'custom_tool_call_output', 'function_call_output'];
/** A file of this many lines and none of a known type is reported: Codex may have renamed them all. */
const UNKNOWN_LINES_REPORTED = 3;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Text without control characters, trimmed and cut to `max`; blank counts as unknown. */
function clean(text: string | undefined, max: number): string | undefined {
  if (text === undefined) return undefined;
  const value = stripControl(text).trim();
  return value === '' ? undefined : clampText(value, max);
}

/** The first line of the first message, as a title: cut at its end, so that it reads from its start. */
function titleLine(text: string | undefined): string | undefined {
  const value = text === undefined ? '' : stripControl(text).trim().split('\n')[0]?.trim() ?? '';
  return value === '' ? undefined : clampStart(value, MAX_TITLE);
}

function timeOf(entry: Record<string, unknown>): number | undefined {
  const at = Date.parse(str(entry.timestamp) ?? '');
  return Number.isNaN(at) ? undefined : at;
}

/** The text parts of a `response_item` message, joined. */
function messageText(content: unknown, kind: string): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts = content.filter(isRecord).filter((part) => part.type === kind).map((part) => str(part.text) ?? '');
  const text = parts.join('\n').trim();
  return text === '' ? undefined : text;
}

/** A user message Codex adds itself (instructions, the environment) rather than one the user typed. */
function isTypedByUser(payload: Record<string, unknown>, text: string): boolean {
  const meta = payload.internal_chat_message_metadata_passthrough;
  const kinds = isRecord(meta) && Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds : undefined;
  if (kinds !== undefined) return kinds.includes('user.text');
  return !text.startsWith('<');
}

/** The value of a string argument `name` in code-mode JavaScript source, e.g. `cmd:"npm test"`. */
function jsStringArg(source: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(source);
  if (match === null) return undefined;
  try {
    return JSON.parse(`"${match[1] ?? ''}"`) as string;
  } catch {
    return undefined;
  }
}

/** What a started call is: a shell command, a file edit, or unknown. */
function readCall(name: string | undefined, input: string | undefined): PendingCall {
  if (input === undefined) return { escalated: false };
  let cmd: string | undefined;
  let escalated = false;
  let patch = false;
  if (name === 'exec') {
    // Code-mode: the call is JavaScript source for Codex's code host.
    cmd = jsStringArg(input, 'cmd');
    escalated = jsStringArg(input, 'sandbox_permissions') === 'require_escalated';
    patch = input.includes('*** Begin Patch');
  } else {
    // A plain function call: JSON arguments.
    try {
      const args: unknown = JSON.parse(input);
      if (isRecord(args)) {
        cmd = str(args.cmd) ?? (Array.isArray(args.command) ? args.command.filter((p) => typeof p === 'string').join(' ') : undefined);
        escalated = args.sandbox_permissions === 'require_escalated';
      }
    } catch {
      // Not JSON: nothing to show.
    }
  }
  const label = patch ? 'apply_patch' : cmd === undefined ? undefined : clean(`exec: ${cmd.split('\n')[0] ?? ''}`, MAX_ACTIVITY);
  return { label, escalated };
}

/** The plan of an `update_plan` call, as card progress; undefined when it is not one. */
function readPlan(argumentsText: string | undefined): Progress | undefined {
  if (argumentsText === undefined) return undefined;
  let args: unknown;
  try {
    args = JSON.parse(argumentsText);
  } catch {
    return undefined;
  }
  if (!isRecord(args) || !Array.isArray(args.plan)) return undefined;
  const statusOf = (s: unknown): TaskStatus => (s === 'completed' ? 'done' : s === 'in_progress' ? 'inProgress' : 'pending');
  const items = args.plan.filter(isRecord).flatMap((item) => {
    const label = clean(str(item.step), MAX_FIELD);
    return label === undefined ? [] : [{ label, status: statusOf(item.status) }];
  });
  if (items.length === 0) return undefined;
  const current = items.find((item) => item.status === 'inProgress')?.label;
  return { done: items.filter((item) => item.status === 'done').length, total: items.length, current, items };
}

/** Folds the lines of one rollout into a summary. Pure. */
export class RolloutAccumulator implements LineAccumulator<RolloutSummary> {
  private readonly s: RolloutSummary = { turnRunning: false };
  /** Calls started and not ended, by call id, in start order. */
  private readonly calls = new Map<string, PendingCall>();
  private lines = 0;
  private known = 0;
  private metaSeen = false;

  add(entry: unknown): void {
    if (!isRecord(entry)) return;
    this.lines++;
    const payload = entry.payload;
    if (!isRecord(payload)) return;
    const at = timeOf(entry);
    switch (entry.type) {
      case 'session_meta':
        this.known++;
        return this.meta(payload);
      case 'turn_context': {
        this.known++;
        this.s.model = clean(str(payload.model), MAX_FIELD) ?? this.s.model;
        // Null when the user never chose one: the model's default, which the file does not name.
        this.s.effort = clean(str(payload.effort), MAX_FIELD);
        const cwd = str(payload.cwd);
        if (cwd !== undefined) this.s.latestCwd = clampStart(stripControl(cwd), MAX_PATH);
        return;
      }
      case 'event_msg':
        this.known++;
        return this.event(payload, at);
      case 'response_item':
        this.known++;
        return this.item(payload, at);
      default: return;
    }
  }

  summary(): RolloutSummary {
    const pending = [...this.calls.values()];
    const notes: string[] = [];
    // Known lines without the one that names the session: it would be hidden for good.
    if (this.known > 0 && !this.metaSeen) notes.push('session-meta');
    if (this.known === 0 && this.lines >= UNKNOWN_LINES_REPORTED) notes.push('no-known-lines');
    const summary: RolloutSummary = {
      ...this.s,
      formatNotes: notes.length === 0 ? undefined : notes,
      tokens: this.s.tokens && { ...this.s.tokens },
      // A call left without an end when its turn ended (stopped) is not running.
      pending: this.s.turnRunning ? pending[pending.length - 1] : undefined,
    };
    for (const key of Object.keys(summary) as (keyof RolloutSummary)[]) {
      if (summary[key] === undefined) delete summary[key];
    }
    return summary;
  }

  private meta(p: Record<string, unknown>): void {
    // `id` is the thread's own; `session_id` is, on a thread Codex started, that of the thread the user started.
    const threadId = clean(str(p.id) ?? str(p.session_id), MAX_FIELD);
    // The first one names the file's thread. A thread started as a copy of another goes on with that one's lines,
    // its `session_meta` among them: those say nothing about this thread. One of the same thread is read again.
    if (this.metaSeen && threadId !== this.s.threadId) return;
    this.metaSeen = true;
    this.s.version = clean(str(p.cli_version), MAX_FIELD);
    this.s.threadId = threadId;
    this.s.originator = clean(str(p.originator), MAX_FIELD);
    // `source` is a word on a thread the user started and an object on one Codex started; `originator` is the same on both.
    const sub = isRecord(p.source) ? p.source.subagent ?? undefined : undefined;
    const spawn = isRecord(sub) && isRecord(sub.thread_spawn) ? sub.thread_spawn : undefined;
    this.s.parentThreadId = clean(str(p.parent_thread_id) ?? str(spawn?.parent_thread_id), MAX_FIELD);
    this.s.child = spawn !== undefined ? 'agent' : sub !== undefined || this.s.parentThreadId !== undefined ? 'helper' : undefined;
    const cwd = str(p.cwd);
    this.s.cwd = cwd === undefined ? undefined : clampStart(stripControl(cwd), MAX_PATH);
    this.s.branch = isRecord(p.git) ? clean(str(p.git.branch), MAX_FIELD) : undefined;
    const started = Date.parse(str(p.timestamp) ?? '');
    this.s.startedAt = Number.isNaN(started) ? undefined : started;
  }

  private event(p: Record<string, unknown>, at: number | undefined): void {
    switch (p.type) {
      case 'task_started':
        this.s.turnRunning = true;
        this.s.turnChangedAt = at;
        this.calls.clear();
        return;
      case 'task_complete': {
        this.endTurn(at);
        const last = str(p.last_agent_message);
        if (last !== undefined && last.trim() !== '') this.setText(last, at);
        return;
      }
      case 'turn_aborted':
        this.endTurn(at);
        return;
      case 'token_count': return this.tokens(p.info);
      default: return;
    }
  }

  private item(p: Record<string, unknown>, at: number | undefined): void {
    switch (p.type) {
      case 'message': {
        if (p.role === 'assistant') {
          const text = messageText(p.content, 'output_text');
          if (text !== undefined) this.setText(text, at);
        } else if (p.role === 'user' && this.s.firstUserText === undefined) {
          const text = messageText(p.content, 'input_text');
          if (text !== undefined && isTypedByUser(p, text)) this.s.firstUserText = titleLine(text);
        }
        return;
      }
      case 'custom_tool_call':
      case 'function_call': {
        const callId = str(p.call_id);
        const name = str(p.name);
        const input = str(p.input) ?? str(p.arguments);
        if (name === 'update_plan') {
          this.s.progress = readPlan(input) ?? this.s.progress;
          return;
        }
        if (callId !== undefined) this.calls.set(callId, readCall(name, input));
        return;
      }
      case 'custom_tool_call_output':
      case 'function_call_output': {
        const callId = str(p.call_id);
        if (callId !== undefined) this.calls.delete(callId);
        return;
      }
      default: return;
    }
  }

  private endTurn(at: number | undefined): void {
    this.s.turnRunning = false;
    this.s.turnChangedAt = at;
    this.calls.clear();
  }

  private setText(text: string, at: number | undefined): void {
    const value = stripControl(text).trim();
    if (value === '') return;
    this.s.lastText = value.length > MAX_LAST_TEXT ? `…${value.slice(value.length - MAX_LAST_TEXT)}` : value;
    this.s.lastTextAt = at;
  }

  /** Codex's input count includes the cached part; the card's `input` is the part read fresh. */
  private tokens(info: unknown): void {
    if (!isRecord(info)) return;
    const total = info.total_token_usage;
    if (isRecord(total)) {
      const input = num(total.input_tokens);
      const cached = num(total.cached_input_tokens) ?? 0;
      const output = num(total.output_tokens);
      if (input !== undefined && output !== undefined) {
        this.s.tokens = {
          ...zeroTokens(),
          input: Math.max(0, input - cached),
          cacheRead: cached,
          cacheWrite: num(total.cache_write_input_tokens) ?? 0,
          output,
        };
      }
    }
    const last = info.last_token_usage;
    if (isRecord(last)) this.s.contextSize = num(last.input_tokens) ?? this.s.contextSize;
  }
}

/** Reads one rollout file incrementally. */
export class RolloutReader extends JsonlReader<RolloutSummary> {
  constructor(path: string) {
    super(path, () => new RolloutAccumulator());
  }
}
