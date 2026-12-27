// Reads a Copilot session's `events.jsonl` incrementally. Undocumented format (docs/design/copilot-internals.md):
// a missing or wrong-typed field is left unknown, and a malformed line or an unknown type is skipped. `turnId` is
// never used: it restarts with every user message. Nothing here throws.
import { clampStart, clampText, stripControl } from '../../model/format';
import { zeroTokens, type TokenTotals } from '../../model/sessionRecord';
import { JsonlReader, type LineAccumulator } from '../jsonlReader';

export const MAX_LAST_TEXT = 4000;
const MAX_FIELD = 200;
const MAX_PATH = 1024;
const MAX_ACTIVITY = 80;
const MAX_TITLE = 120;
/** The tool with which the agent puts a question to the user and waits. */
const ASK_TOOL = 'ask_user';

export interface CopilotSummary {
  /** The file holds `session.start`. */
  started: boolean;
  version?: string;
  startedAt?: number;
  cwd?: string;
  branch?: string;
  model?: string;
  effort?: string;
  /** The start of the first thing the user typed. */
  firstUserText?: string;
  turnOpen: boolean;
  /** When the open turn began, or when the last one closed. */
  turnChangedAt?: number;
  /** The session ended cleanly and nothing was written since. */
  shutDown: boolean;
  /** That end came while a turn was open: the turn was cut off, not finished. Left out otherwise. */
  shutMidTurn?: true;
  lastText?: string;
  lastTextAt?: number;
  /** The newest time on any line. */
  lastLineAt?: number;
  tokens?: TokenTotals;
  /** A permission request is unanswered, or the agent's question is. */
  waiting: boolean;
  /** What it waits for. */
  waitLabel?: string;
  /** A tool started and has not ended. */
  toolOpen: boolean;
  /** The tool started last and still open. */
  activity?: string;
  /** The kinds of shape the file was expected to have and did not (`formatNotes.ts`). Left out when none. */
  formatNotes?: string[];
}

/** The event types `CopilotAccumulator.add` reads; the rest is skipped. */
export const KNOWN_EVENT_TYPES: readonly string[] = [
  'session.start', 'session.resume', 'session.shutdown', 'session.model_change', 'session.usage_record', 'abort',
  'user.message', 'assistant.turn_start', 'assistant.turn_end', 'assistant.message',
  'tool.execution_start', 'tool.execution_complete', 'permission.requested', 'permission.completed',
];
/** The last is the refusal of a run with no rule for the command and nobody to ask. */
export const KNOWN_PERMISSION_RESULTS: readonly string[] = [
  'approved', 'denied-interactively-by-user', 'cancelled', 'denied-no-approval-rule-and-could-not-request-from-user',
];
/** A file of this many lines and none of a known type is reported: Copilot may have renamed them all. */
const UNKNOWN_LINES_REPORTED = 3;

type Fields = Record<string, unknown>;
const isRecord = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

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

function time(value: unknown): number | undefined {
  const at = Date.parse(str(value) ?? '');
  return Number.isNaN(at) ? undefined : at;
}

/** `name: detail` on one line; just the name without a detail. */
function label(name: string | undefined, detail: string | undefined): string | undefined {
  const first = detail?.trim().split('\n')[0];
  return clean(name !== undefined && first ? `${name}: ${first}` : name ?? first, MAX_ACTIVITY);
}

interface OpenTool { label?: string; asks: boolean; subagent: boolean }

/** Folds the lines of one session into a summary. Pure. */
export class CopilotAccumulator implements LineAccumulator<CopilotSummary> {
  private readonly s: Pick<CopilotSummary, 'started' | 'turnOpen' | 'shutDown'> & Partial<CopilotSummary> =
    { started: false, turnOpen: false, shutDown: false };
  /** Tools started and not ended, by call id, in start order. */
  private readonly tools = new Map<string, OpenTool>();
  /** Permission requests not answered, by request id, in order. */
  private readonly permissions = new Map<string, string | undefined>();
  private lastHadTools = false;
  private lines = 0;
  private known = 0;
  private unknownResult = false;

  add(entry: unknown): void {
    if (!isRecord(entry)) return;
    this.lines++;
    const type = str(entry.type);
    if (type === undefined) return;
    if (KNOWN_EVENT_TYPES.includes(type)) this.known++;
    const at = time(entry.timestamp);
    if (at !== undefined) this.s.lastLineAt = Math.max(this.s.lastLineAt ?? 0, at);
    const data = isRecord(entry.data) ? entry.data : {};
    // A subagent's lines sit in its parent's file; they neither open nor close the main turn.
    const subagent = str(entry.agentId) !== undefined || str(data.parentToolCallId) !== undefined;
    switch (type) {
      case 'session.start': return this.start(data, at);
      // A resume says where the session runs from now on.
      case 'session.resume': return this.folder(data);
      case 'session.shutdown': {
        const midTurn = this.s.turnOpen;
        this.close(at);
        this.s.shutDown = true;
        this.s.shutMidTurn = midTurn || undefined;
        return;
      }
      case 'abort': return this.close(at);
      case 'session.model_change':
        // A subagent's own model (source "agent") is written into its parent's file: not the session's.
        if (subagent) return;
        this.s.model = clean(str(data.newModel), MAX_FIELD) ?? this.s.model;
        // Null when the new model takes no effort: the old one no longer applies.
        if (data.reasoningEffort === null) this.s.effort = undefined;
        else this.s.effort = clean(str(data.reasoningEffort), MAX_FIELD) ?? this.s.effort;
        return;
      case 'session.usage_record': return this.usage(data.usage);
      case 'user.message': return subagent ? undefined : this.userMessage(data, at);
      case 'assistant.turn_start':
        if (!subagent) this.open(at);
        return;
      case 'assistant.turn_end':
        if (!subagent && !this.lastHadTools && this.permissions.size === 0 && ![...this.tools.values()].some((t) => !t.subagent)) this.close(at);
        return;
      case 'assistant.message': return subagent ? undefined : this.message(data, at);
      case 'tool.execution_start': return this.toolStart(data, subagent);
      case 'tool.execution_complete': {
        const id = str(data.toolCallId);
        if (id !== undefined) this.tools.delete(id);
        return;
      }
      case 'permission.requested': return this.permissionAsked(data);
      case 'permission.completed': return this.permissionAnswered(data);
      default: return;
    }
  }

  summary(): CopilotSummary {
    const tools = [...this.tools.values()];
    const question = tools.filter((t) => t.asks).pop();
    const permissions = [...this.permissions.values()];
    const waiting = permissions.length > 0 || question !== undefined;
    const notes: string[] = [];
    // Known lines without the one that makes the session a session: it would be hidden for good.
    if (this.known > 0 && !this.s.started) notes.push('session-start');
    if (this.known === 0 && this.lines >= UNKNOWN_LINES_REPORTED) notes.push('no-known-lines');
    if (this.unknownResult) notes.push('permission-result');
    const summary: CopilotSummary = {
      ...this.s,
      tokens: this.s.tokens && { ...this.s.tokens },
      waiting,
      waitLabel: permissions[permissions.length - 1] ?? question?.label,
      toolOpen: tools.length > 0,
      activity: tools[tools.length - 1]?.label,
      formatNotes: notes.length === 0 ? undefined : notes,
    };
    for (const key of Object.keys(summary) as (keyof CopilotSummary)[]) {
      if (summary[key] === undefined) delete summary[key];
    }
    return summary;
  }

  private start(d: Fields, at: number | undefined): void {
    // A resumed session starts again: nothing from before it is still open.
    this.tools.clear();
    this.permissions.clear();
    this.lastHadTools = false;
    this.s.turnOpen = false;
    this.s.shutDown = false;
    this.s.shutMidTurn = undefined;
    this.s.started = true;
    this.s.version = clean(str(d.copilotVersion), MAX_FIELD) ?? this.s.version;
    this.s.startedAt ??= time(d.startTime) ?? at;
    this.s.model = clean(str(d.selectedModel), MAX_FIELD) ?? this.s.model;
    this.s.effort = clean(str(d.reasoningEffort), MAX_FIELD) ?? this.s.effort;
    this.folder(d);
  }

  /** The folder and branch a `context` names; what it leaves out stays, except the branch of a folder left behind. */
  private folder(d: Record<string, unknown>): void {
    const context = isRecord(d.context) ? d.context : {};
    const named = str(context.cwd);
    const cwd = named === undefined ? this.s.cwd : clampStart(stripControl(named), MAX_PATH);
    const moved = cwd !== this.s.cwd;
    this.s.cwd = cwd;
    this.s.branch = clean(str(context.branch), MAX_FIELD) ?? (moved ? undefined : this.s.branch);
  }

  private open(at: number | undefined): void {
    if (!this.s.turnOpen) this.s.turnChangedAt = at;
    this.s.turnOpen = true;
    this.s.shutDown = false;
    this.s.shutMidTurn = undefined;
  }

  private close(at: number | undefined): void {
    this.s.turnOpen = false;
    this.s.turnChangedAt = at;
    this.lastHadTools = false;
    this.tools.clear();
    this.permissions.clear();
  }

  private userMessage(d: Fields, at: number | undefined): void {
    // A message with a `source` was added by Copilot (memory, say), not typed.
    if (str(d.source) !== undefined) return;
    this.lastHadTools = false;
    this.open(at);
    this.s.firstUserText ??= titleLine(str(d.content));
  }

  private message(d: Fields, at: number | undefined): void {
    this.lastHadTools = Array.isArray(d.toolRequests) && d.toolRequests.length > 0;
    this.s.model = clean(str(d.model), MAX_FIELD) ?? this.s.model;
    const text = stripControl(str(d.content) ?? '').trim();
    if (text === '') return;
    this.s.lastText = text.length > MAX_LAST_TEXT ? `…${text.slice(text.length - MAX_LAST_TEXT)}` : text;
    this.s.lastTextAt = at;
  }

  private toolStart(d: Fields, subagent: boolean): void {
    const id = str(d.toolCallId);
    if (id === undefined) return;
    const name = str(d.toolName);
    const args = isRecord(d.arguments) ? d.arguments : {};
    const asks = name === ASK_TOOL;
    const detail = asks ? str(args.message) : str(args.description) ?? str(args.command) ?? str(args.path);
    this.tools.set(id, { label: asks ? clean(detail?.split('\n')[0], MAX_ACTIVITY) : label(name, detail), asks, subagent });
  }

  private permissionAsked(d: Fields): void {
    const id = str(d.requestId);
    if (id === undefined) return;
    const request = isRecord(d.permissionRequest) ? d.permissionRequest : {};
    this.permissions.set(id, label(str(request.kind), str(request.fullCommandText) ?? str(request.intention)));
  }

  private permissionAnswered(d: Fields): void {
    const id = str(d.requestId);
    if (id !== undefined) this.permissions.delete(id);
    const kind = isRecord(d.result) ? str(d.result.kind) : undefined;
    if (kind === undefined || !KNOWN_PERMISSION_RESULTS.includes(kind)) this.unknownResult = true;
  }

  /** Copilot's input count includes what was read from and written to the cache; the card's `input` is the rest. */
  private usage(value: unknown): void {
    if (!isRecord(value)) return;
    const cacheRead = num(value.cacheReadTokens);
    const cacheWrite = num(value.cacheWriteTokens);
    const t = this.s.tokens ?? zeroTokens();
    this.s.tokens = {
      input: t.input + Math.max(0, num(value.inputTokens) - cacheRead - cacheWrite),
      output: t.output + num(value.outputTokens),
      cacheRead: t.cacheRead + cacheRead,
      cacheWrite: t.cacheWrite + cacheWrite,
    };
    this.s.model ??= clean(str(value.model), MAX_FIELD);
  }
}

/** Reads one `events.jsonl` incrementally. */
export class CopilotEventsReader extends JsonlReader<CopilotSummary> {
  constructor(path: string) {
    super(path, () => new CopilotAccumulator());
  }
}
