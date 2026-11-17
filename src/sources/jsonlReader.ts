// Reads a JSON-lines file incrementally: only the bytes appended since the last read, one parsed line at a time,
// into a tool's own accumulator. Shared by every tool that keeps its sessions as JSON lines. Nothing here throws.
import { open, type FileHandle } from 'node:fs/promises';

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

/** Folds parsed lines into a summary. Pure; `add` never throws. */
export interface LineAccumulator<S> {
  add(entry: unknown): void;
  summary(): S;
}

/**
 * Reads one JSON-lines file. Each `refresh()` reads only the bytes appended since the previous
 * call; a shorter file than last time means it was rewritten, and reading starts over from 0.
 * The read buffer belongs to one call: between calls a reader holds only the summary state and
 * the bytes of an unterminated last line.
 */
export class JsonlReader<S> {
  private accumulator: LineAccumulator<S>;
  /** Bytes consumed so far, including the unterminated tail held in `carry`. */
  private offset = 0;
  /** The bytes of a line that has no newline yet. Bytes, not text: a character may be cut in two. */
  private carry: Buffer = Buffer.alloc(0);
  private queue: Promise<unknown> = Promise.resolve();
  /** Which file the bytes so far came from, to notice a file replaced by another file. */
  private identity?: FileIdentity;
  /** Whether the last read reached the size the file had when that read began. */
  private complete = false;

  constructor(private readonly path: string, private readonly makeAccumulator: () => LineAccumulator<S>) {
    this.accumulator = makeAccumulator();
  }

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
  refresh(): Promise<S> {
    const next = this.queue.then(() => this.read());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private reset(): void {
    this.accumulator = this.makeAccumulator();
    this.offset = 0;
    this.carry = Buffer.alloc(0);
    this.identity = undefined;
  }

  private async read(): Promise<S> {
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
