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

const ENDED_STOP_REASONS: ReadonlySet<string> = new Set(['end_turn', 'stop_sequence']);

export interface TranscriptSummary {
  title?: string; branch?: string; cwd?: string; model?: string; effort?: string;
  tokens: TokenTotals; contextSize?: number;
  lastText?: string; lastTextAt?: number; lastAssistantAt?: number; lastEntryAt?: number;
  activity?: string;
  turnEnded: boolean;
  pendingTool?: { id: string; name: string; label: string };
  taskCalls: { tool: string; input: unknown; at?: number }[];   // raw task-tool calls, interpreted in Task 5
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

/** `"<tool>: <first string value of the input, one line, at most 80 chars>"`, or `"<tool>"`. */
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

/** Whether a `user` entry carries something the user typed, as opposed to tool results only. */
function hasPromptContent(entry: Json, message: Json): boolean {
  // `isMeta` entries are written by Claude Code itself (caveats, command output), not typed.
  if (entry.isMeta === true) return false;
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
  private tokens = zeroTokens();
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
  private readonly taskCalls: TranscriptSummary['taskCalls'] = [];

  /** Takes one parsed line. Anything that is not a known, well-formed entry is ignored. */
  add(entry: unknown): void {
    if (!isObject(entry)) return;
    const at = timestampOf(entry);
    if (at !== undefined) this.lastEntryAt = at;

    switch (entry.type) {
      case 'ai-title': {
        const title = str(entry, 'aiTitle');
        if (title !== undefined) this.title = title;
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

    this.model = str(message, 'model') ?? this.model;
    this.effort = str(entry, 'effort') ?? this.effort;
    this.branch = str(entry, 'gitBranch') ?? this.branch;
    this.cwd = str(entry, 'cwd') ?? this.cwd;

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
        const name = str(block, 'name');
        if (name === undefined) continue;
        const label = activityLabel(name, block.input);
        this.activity = label;
        const id = str(block, 'id');
        if (id !== undefined) {
          this.unanswered.delete(id); // a repeated id moves to the end
          this.unanswered.set(id, { id, name, label });
        }
        if (TASK_TOOLS.has(name)) this.taskCalls.push({ tool: name, input: block.input, at });
      }
    }
  }

  private addUser(entry: Json): void {
    const message = entry.message;
    if (!isObject(message)) return;
    if (hasPromptContent(entry, message)) this.promptSinceAssistant = true;
    if (!Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (!isObject(block) || block.type !== 'tool_result') continue;
      const id = str(block, 'tool_use_id');
      if (id !== undefined) this.unanswered.delete(id);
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
      taskCalls: [...this.taskCalls],
    };
    for (const key of Object.keys(summary) as (keyof TranscriptSummary)[]) {
      if (summary[key] === undefined) delete summary[key];
    }
    return summary;
  }
}

const CHUNK_SIZE = 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * Reads one transcript file. Each `refresh()` reads only the bytes appended since the previous
 * call; a shorter file than last time means it was rewritten, and reading starts over from 0.
 */
export class TranscriptReader {
  private accumulator = new TranscriptAccumulator();
  /** Bytes consumed so far, including the unterminated tail held in `carry`. */
  private offset = 0;
  /** The bytes of a line that has no newline yet. Bytes, not text: a character may be cut in two. */
  private carry: Buffer = Buffer.alloc(0);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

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
  }

  private async read(): Promise<TranscriptSummary> {
    let handle: FileHandle;
    try {
      handle = await open(this.path, 'r');
    } catch (err) {
      // A missing file has nothing to say; any other failure keeps what was read before.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') this.reset();
      return this.accumulator.summary();
    }
    try {
      const { size } = await handle.stat();
      if (size < this.offset) this.reset();
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(1, size - this.offset)));
      while (this.offset < size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - this.offset), this.offset);
        if (bytesRead === 0) break;
        this.offset += bytesRead;
        this.consume(buffer.subarray(0, bytesRead));
      }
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
