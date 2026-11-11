// Counts subagent tokens in the background, one transcript at a time: each file is read to its
// end by a fresh `TranscriptReader` that is dropped afterwards. Finished subagents are looked up
// in, and stored to, the token cache, so a restart does not read them again.
import type { CountJob, SubagentTracker } from './subagents';
import type { TokenCache } from './tokenCache';
import { TranscriptReader } from './transcript';

/** The cache file is written at most this often, and on `dispose()`. */
export const CACHE_FLUSH_MS = 10_000;

export interface SubagentTotalsOptions {
  cache: TokenCache;
  /** The trackers to count for, most important session first; asked again before every file. */
  trackers(): SubagentTracker[];
  now(): number;
  /** A session's subagent total became known or changed. */
  onTotalChanged(): void;
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class SubagentTotals {
  private running?: Promise<void>;
  private loaded?: Promise<void>;
  private flushing?: Promise<void>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private lastFlushAt = -Infinity;
  private stopped = false;

  constructor(private readonly options: SubagentTotalsOptions) {}

  /** True while a file is being counted or the cache is being written. */
  get busy(): boolean {
    return this.running !== undefined || this.flushing !== undefined;
  }

  /** Starts counting if anything is left to count; a call while counting runs changes nothing. */
  kick(): void {
    if (this.stopped || this.running !== undefined) return;
    this.running = this.run();
  }

  /** Resolves when the current counting and cache write, if any, are over. */
  async settled(): Promise<void> {
    while (this.running !== undefined || this.flushing !== undefined) {
      await this.running;
      await this.flushing;
    }
  }

  /** Stops after the file being read now, and writes the cache one last time. */
  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.flushNow();
  }

  private async run(): Promise<void> {
    try {
      this.loaded ??= this.options.cache.load();
      await this.loaded;
      while (!this.stopped) {
        const pick = this.pick();
        if (pick === undefined) break;
        try {
          await this.count(pick.tracker, pick.job);
        } catch {
          pick.tracker.setFailed(pick.job, this.options.now()); // never an unhandled rejection
        }
        await nextTurn();
      }
    } finally {
      this.running = undefined;
    }
  }

  /** A file never counted comes before a recount, across all sessions. */
  private pick(): { tracker: SubagentTracker; job: CountJob } | undefined {
    const now = this.options.now();
    let recount: { tracker: SubagentTracker; job: CountJob } | undefined;
    for (const tracker of this.options.trackers()) {
      const job = tracker.nextJob(now);
      if (job === undefined) continue;
      if (job.uncounted) return { tracker, job };
      recount ??= { tracker, job };
    }
    return recount;
  }

  private async count(tracker: SubagentTracker, job: CountJob): Promise<void> {
    const { cache } = this.options;
    const cached = job.finished && job.tokens === undefined ? cache.get(job.path, job.size, job.mtimeMs) : undefined;
    let tokens = job.tokens ?? cached;
    if (tokens === undefined) {
      const reader = new TranscriptReader(job.path);
      const summary = await reader.refresh();
      if (this.stopped) return;
      // A read that failed, or stopped short of the size the scan saw, is no count: it would be a partial sum.
      if (!reader.atEnd || reader.consumed < job.size) {
        tracker.setFailed(job, this.options.now());
        return;
      }
      tokens = summary.tokens;
    }
    if (job.finished && cached === undefined) {
      cache.set(job.path, job.size, job.mtimeMs, tokens);
      this.scheduleFlush();
    }
    if (tracker.setCount(job, tokens, this.options.now())) this.options.onTotalChanged();
  }

  private scheduleFlush(): void {
    if (this.stopped || this.flushTimer !== undefined) return;
    const wait = this.lastFlushAt + CACHE_FLUSH_MS - Date.now();
    if (wait <= 0) {
      this.flushNow();
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushNow();
    }, wait);
    this.flushTimer.unref?.();
  }

  private flushNow(): void {
    this.lastFlushAt = Date.now();
    const write = this.options.cache.flush().finally(() => {
      if (this.flushing === write) this.flushing = undefined;
    });
    this.flushing = write;
  }
}
