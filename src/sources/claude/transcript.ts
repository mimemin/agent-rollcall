// Reads a session transcript, `<claudeHome>/projects/<slug>/<sessionId>.jsonl`, incrementally.
// Undocumented format (see docs/design/claude-code-internals.md): a missing or wrong-typed field
// is left unknown, and a malformed line or an unknown entry type is skipped. Nothing here throws.
//
// Two halves: `TranscriptAccumulator` folds parsed entries into a summary (pure, no I/O), and
// `TranscriptReader` feeds it the lines appended to the file since the last call.
import { open, type FileHandle } from 'node:fs/promises';
import { clampStart, clampText, stripControl } from '../../model/format';
import { zeroTokens, type TokenTotals } from '../../model/sessionRecord';

export const MAX_LAST_TEXT = 4000;
const MAX_ACTIVITY = 80;

/** The task-tool names of the internals note's "Task list" section. Calls are interpreted in Task 5. */
export const TASK_TOOL_NAMES: readonly string[] = ['TaskCreate', 'TaskUpdate', 'TodoWrite'];
const TASK_TOOLS: ReadonlySet<string> = new Set(TASK_TOOL_NAMES);

/** The tool names that start a subagent (`Agent`, and `Task` in older versions). */
export const AGENT_TOOL_NAMES: readonly string[] = ['Agent', 'Task'];

const ENDED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'stop_sequence']);
/** Every other free-text field that leaves the reader is cut to this many characters. */
const MAX_FIELD = 200;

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
  tokens: TokenTotals; contextSize?: number;
  lastText?: string; lastTextAt?: number; lastAssistantAt?: number; lastEntryAt?: number;
  activity?: string;
  turnEnded: boolean;
  pendingTool?: { id: string; name: string; label: string };
  taskCalls: TaskCall[];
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
  /** Tool calls without a result yet, in call order. */
  private readonly unanswered = new Map<string, { id: string; name: string; label: string }>();
  private taskCalls: TaskCall[] = [];
  /** Task calls whose `tool_result` has not been read yet, by `tool_use` id. */
  private readonly taskCallsAwaitingResult = new Map<string, TaskCall>();

  /** Takes one parsed line. Anything that is not a known, well-formed entry is ignored. */
  add(entry: unknown): void {
    if (!isObject(entry)) return;
    const at = timestampOf(entry);
    if (at !== undefined) this.lastEntryAt = at;

    switch (entry.type) {
      case 'ai-title': {
        this.title = bounded(str(entry, 'aiTitle')) ?? this.title;
        return;
      }
      case 'assistant':
        this.addAssistant(entry, at);
        return;
      case 'user':
        this.addUser(entry);
        return;
      default:
        // Includes `api-request-blob`, whose copies of tool_use blocks must not be counted.
        return;
    }
  }

  private addAssistant(entry: Json, at: number | undefined): void {
    const message = entry.message;
    if (!isObject(message)) return;
    if (at !== undefined) this.lastAssistantAt = at;

    this.model = bounded(str(message, 'model')) ?? this.model;
    this.effort = bounded(str(entry, 'effort')) ?? this.effort;
    this.branch = bounded(str(entry, 'gitBranch')) ?? this.branch;
    this.cwd = bounded(str(entry, 'cwd')) ?? this.cwd;

    const stopReason = str(message, 'stop_reason');
    this.lastAssistantEnded = stopReason !== undefined && ENDED_STOP_REASONS.has(stopReason);
    this.promptSinceAssistant = false;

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

  private addUser(entry: Json): void {
    const message = entry.message;
    if (!isObject(message)) return;
    if (hasPromptContent(message)) this.promptSinceAssistant = true;
    if (!Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (!isObject(block) || block.type !== 'tool_result') continue;
      const id = str(block, 'tool_use_id');
      if (id === undefined) continue;
      this.unanswered.delete(id);
      const call = this.taskCallsAwaitingResult.get(id);
      if (call === undefined) continue;
      this.taskCallsAwaitingResult.delete(id);
      const text = resultTextOf(block.content);
      if (text !== undefined) call.resultText = clampStart(stripControl(text), MAX_FIELD);
      call.isError = block.is_error === true;
    }
  }

  summary(): TranscriptSummary {
    let pendingTool: TranscriptSummary['pendingTool'];
    for (const call of this.unanswered.values()) pendingTool = call;
    const summary: TranscriptSummary = {
      title: this.title, branch: this.branch, cwd: this.cwd, model: this.model, effort: this.effort,
      tokens: { ...this.tokens }, contextSize: this.contextSize,
      lastText: this.lastText, lastTextAt: this.lastTextAt,
      lastAssistantAt: this.lastAssistantAt, lastEntryAt: this.lastEntryAt,
      activity: this.activity,
      turnEnded: this.lastAssistantEnded && !this.promptSinceAssistant,
      pendingTool: pendingTool && { ...pendingTool },
      // Copies: a call's result is filled in later and must not change a summary already handed out.
      taskCalls: this.taskCalls.map((call) => ({ ...call })),
    };
    for (const key of Object.keys(summary) as (keyof TranscriptSummary)[]) {
      if (summary[key] === undefined) delete summary[key];
    }
    return summary;
  }
}

const CHUNK_SIZE = 1024 * 1024;
const NEWLINE = 0x0a;

/** Bigints: an NTFS file index can pass 2^53, where two numbers could round to the same value. */
interface FileIdentity { dev: bigint; ino: bigint; birthtimeNs: bigint }

/**
 * Whether `now` is a different file from `before`: by device and inode (Node fills `ino` from the
 * NTFS file index on Windows) when both are known, else by creation time when both are known.
 */
function isOtherFile(before: FileIdentity | undefined, now: FileIdentity): boolean {
  if (before === undefined) return false;
  if (before.ino !== 0n && now.ino !== 0n) return before.ino !== now.ino || before.dev !== now.dev;
  if (before.birthtimeNs !== 0n && now.birthtimeNs !== 0n) return before.birthtimeNs !== now.birthtimeNs;
  return false;
}

/**
 * Reads one transcript file. Each `refresh()` reads only the bytes appended since the previous
 * call; a shorter file than last time means it was rewritten, and reading starts over from 0.
 * The read buffer belongs to one call: between calls a reader holds only the summary state and
 * the bytes of an unterminated last line.
 */
export class TranscriptReader {
  private accumulator = new TranscriptAccumulator();
  /** Bytes consumed so far, including the unterminated tail held in `carry`. */
  private offset = 0;
  /** The bytes of a line that has no newline yet. Bytes, not text: a character may be cut in two. */
  private carry: Buffer = Buffer.alloc(0);
  private queue: Promise<unknown> = Promise.resolve();
  /** Which file the bytes so far came from, to notice a transcript replaced by another file. */
  private identity?: FileIdentity;
  /** Whether the last read reached the size the file had when that read began. */
  private complete = false;

  constructor(private readonly path: string) {}

  /** How many bytes of the file have been read so far; less than its size after a failed read. */
  get consumed(): number {
    return this.offset;
  }

  /**
   * True when the last `refresh()` read the file to the size it had when that read began. False
   * before the first read, after a failed open or read, and when the file is gone: the summary
   * then says nothing about the end of the file.
   */
  get atEnd(): boolean {
    return this.complete;
  }

  /** The summary of everything read so far, after reading what was appended. Overlapping calls run one after another. */
  refresh(): Promise<TranscriptSummary> {
    const next = this.queue.then(() => this.read());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private reset(): void {
    this.accumulator = new TranscriptAccumulator();
    this.offset = 0;
    this.carry = Buffer.alloc(0);
    this.identity = undefined;
  }

  private async read(): Promise<TranscriptSummary> {
    this.complete = false;
    let handle: FileHandle;
    try {
      handle = await open(this.path, 'r');
    } catch (err) {
      // A missing file has nothing to say; any other failure keeps what was read before.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') this.reset();
      return this.accumulator.summary();
    }
    try {
      const stat = await handle.stat({ bigint: true });
      const identity: FileIdentity = { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
      const size = Number(stat.size);
      if (size < this.offset || isOtherFile(this.identity, identity)) this.reset();
      this.identity = identity;
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(1, size - this.offset)));
      while (this.offset < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - this.offset), this.offset);
        if (bytesRead === 0) break;
        this.offset += bytesRead;
        this.consume(buffer.subarray(0, bytesRead));
      }
      this.complete = this.offset >= size;
    } catch {
      // Read failed part-way: what was consumed stays, the rest is read next time.
    } finally {
      await handle.close().catch(() => undefined);
    }
    return this.accumulator.summary();
  }

  /** Feeds every complete line of `carry + chunk` to the accumulator and keeps the rest in `carry`. */
  private consume(chunk: Buffer): void {
    const lastNewline = chunk.lastIndexOf(NEWLINE);
    if (lastNewline === -1) {
      this.carry = Buffer.concat([this.carry, chunk]);
      return;
    }
    // A newline byte never occurs inside a multi-byte UTF-8 sequence, so the complete lines decode whole.
    const complete = Buffer.concat([this.carry, chunk.subarray(0, lastNewline)]).toString('utf8');
    this.carry = Buffer.from(chunk.subarray(lastNewline + 1));
    for (const line of complete.split('\n')) {
      if (line.trim() === '') continue;
      try {
        this.accumulator.add(JSON.parse(line));
      } catch {
        // A malformed line is skipped.
      }
    }
  }
}
