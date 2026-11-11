// Tracks one session's subagents: `<sessionId>/subagents/agent-<id>.jsonl` and the
// `agent-<id>.meta.json` beside it (docs/design/claude-code-internals.md, "Subagents").
// Undocumented format: a meta file that is missing, unreadable or malformed says nothing, so
// that subagent counts as not finished. Nothing here throws on a malformed file or a missing folder.
//
// Two jobs, kept apart because one is cheap and one is not. `refresh()` is the activity scan:
// one folder listing, and a meta read plus a stat only for subagents that may still be running.
// Token totals are counted elsewhere (`subagentTotals.ts`), one file at a time, from the jobs
// `nextJob()` hands out; this class only keeps the results.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { zeroTokens, type TokenTotals } from '../../model/sessionRecord';

/** An unfinished subagent whose transcript has not been written for this long is taken as dead. */
export const SUBAGENT_STALE_MS = 30 * 60_000;
/** How often an unfinished subagent taken as dead is looked at again. */
export const COLD_RECHECK_MS = 30_000;
/** An unfinished subagent that keeps writing is counted again at most this often. */
export const SUBAGENT_RECOUNT_MS = 10_000;

/** `tokens` is defined only when every subagent transcript of the session has been counted. */
export interface SubagentInfo { active: number; total: number; blocking: boolean; tokens?: TokenTotals; newestWriteAt?: number }

/** One transcript to count. `tokens`, when set, is a count already made of exactly this size and mtime. */
export interface CountJob {
  name: string; path: string; size: number; mtimeMs: number; finished: boolean;
  /** True when the file has never been counted, so the session's total is unknown until it is. */
  uncounted: boolean;
  tokens?: TokenTotals;
}

const TRANSCRIPT = /^agent-(.+)\.jsonl$/;

interface Meta { finished: boolean; requestShape?: string }

/** What is known about one subagent transcript. */
interface Known {
  finished: boolean;
  background: boolean;
  size: number;
  mtimeMs: number;
  /** When its meta was read and its transcript stat-ed last. */
  checkedAt: number;
  count?: { size: number; mtimeMs: number; tokens: TokenTotals; countedAt: number; final: boolean };
  /** When counting it last failed; it is not tried again before `COLD_RECHECK_MS` has passed. */
  failedAt?: number;
}

/** What the meta file says; an absent, unreadable or malformed file says "not finished". */
async function readMeta(path: string): Promise<Meta> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { finished: false };
    const meta = parsed as Record<string, unknown>;
    return {
      finished: meta.finished === true,
      ...(typeof meta.requestShape === 'string' ? { requestShape: meta.requestShape } : {}),
    };
  } catch {
    return { finished: false };
  }
}

const addTokens = (sum: TokenTotals, add: TokenTotals): void => {
  sum.input += add.input;
  sum.output += add.output;
  sum.cacheRead += add.cacheRead;
  sum.cacheWrite += add.cacheWrite;
};

const sameTokens = (a: TokenTotals | undefined, b: TokenTotals | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.input === b.input && a.output === b.output
    && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite);

export class SubagentTracker {
  /** The subagent transcripts of the last listing, by file name. */
  private readonly known = new Map<string, Known>();
  /** The `now` of the last scan; undefined until the first one. */
  private scannedAt?: number;
  private queue: Promise<unknown> = Promise.resolve();

  /** `dir` is `<project>/<sessionId>/subagents`. */
  constructor(private readonly dir: string) {}

  /** Scans the folder as of `now` (epoch ms) and returns the result. Overlapping calls run one after another. */
  refresh(now: number): Promise<SubagentInfo> {
    const next = this.queue.then(() => this.scan(now));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** The result of the last scan with the counts made since; undefined before the first scan. */
  info(): SubagentInfo | undefined {
    const now = this.scannedAt;
    if (now === undefined) return undefined;
    const info: SubagentInfo = { active: 0, total: 0, blocking: false };
    const tokens = zeroTokens();
    let allCounted = true;
    for (const k of this.known.values()) {
      info.total++;
      if (info.newestWriteAt === undefined || k.mtimeMs > info.newestWriteAt) info.newestWriteAt = k.mtimeMs;
      if (!k.finished && now - k.mtimeMs <= SUBAGENT_STALE_MS) {
        info.active++;
        if (!k.background) info.blocking = true;
      }
      if (k.count === undefined) allCounted = false;
      else addTokens(tokens, k.count.tokens);
    }
    if (allCounted) info.tokens = tokens;
    return info;
  }

  /**
   * The next transcript to count as of `now`, if any: one never counted, a finished one whose last
   * count is older than its end, or an unfinished one that changed and was not counted for a while.
   */
  nextJob(now: number): CountJob | undefined {
    const jobOf = (name: string, k: Known, tokens?: TokenTotals): CountJob => ({
      name, path: join(this.dir, name), size: k.size, mtimeMs: k.mtimeMs, finished: k.finished,
      uncounted: k.count === undefined, ...(tokens === undefined ? {} : { tokens }),
    });
    let recount: CountJob | undefined;
    for (const [name, k] of this.known) {
      if (k.failedAt !== undefined && now - k.failedAt < COLD_RECHECK_MS) continue;
      if (k.count === undefined) return jobOf(name, k);
      if (recount !== undefined) continue;
      const current = k.count.size === k.size && k.count.mtimeMs === k.mtimeMs;
      if (k.finished && !k.count.final) {
        // Counted while it ran; if it has not changed since, that count is the final one.
        recount = jobOf(name, k, current ? k.count.tokens : undefined);
      } else if (!current && !k.finished && now - k.count.countedAt >= SUBAGENT_RECOUNT_MS) {
        recount = jobOf(name, k);
      }
    }
    return recount;
  }

  /** Keeps the totals of `job`. True when the session's subagent total became known or changed. */
  setCount(job: CountJob, tokens: TokenTotals, now: number): boolean {
    const k = this.known.get(job.name);
    if (k === undefined) return false; // gone since the job was handed out
    const before = this.info()?.tokens;
    k.count = { size: job.size, mtimeMs: job.mtimeMs, tokens: { ...tokens }, countedAt: now, final: job.finished };
    delete k.failedAt;
    return !sameTokens(before, this.info()?.tokens);
  }

  /** Counting `job` failed; it is tried again after `COLD_RECHECK_MS`. */
  setFailed(job: CountJob, now: number): void {
    const k = this.known.get(job.name);
    if (k !== undefined) k.failedAt = now;
  }

  private async scan(now: number): Promise<SubagentInfo> {
    let listed: { name: string; isFile: boolean }[];
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      listed = entries.filter((e) => TRANSCRIPT.test(e.name)).map((e) => ({ name: e.name, isFile: e.isFile() }));
    } catch {
      listed = [];
    }

    const present = new Set<string>();
    for (const { name, isFile } of listed) {
      const k = this.known.get(name);
      // A finished subagent is never looked at again: being listed is enough.
      if (k?.finished === true) {
        present.add(name);
        continue;
      }
      if (!isFile) continue;
      const hot = k !== undefined && now - k.mtimeMs <= SUBAGENT_STALE_MS;
      if (k !== undefined && !hot && now - k.checkedAt < COLD_RECHECK_MS) {
        present.add(name);
        continue;
      }
      if (await this.check(name, k, now)) present.add(name);
    }

    for (const name of [...this.known.keys()]) {
      if (!present.has(name)) this.known.delete(name);
    }
    this.scannedAt = now;
    return this.info() as SubagentInfo;
  }

  /** Reads the meta file, then stats the transcript. False when the transcript is gone. */
  private async check(name: string, k: Known | undefined, now: number): Promise<boolean> {
    // Meta first: a subagent that just finished has written its last line before its meta.
    const meta = await readMeta(join(this.dir, name.replace(/\.jsonl$/, '.meta.json')));
    let size: number;
    let mtimeMs: number;
    try {
      const s = await stat(join(this.dir, name));
      if (!s.isFile()) return false;
      size = s.size;
      mtimeMs = s.mtimeMs;
    } catch {
      return false; // gone since the listing
    }
    const background = meta.requestShape === 'background';
    if (k === undefined) {
      this.known.set(name, { finished: meta.finished, background, size, mtimeMs, checkedAt: now });
    } else {
      Object.assign(k, { finished: meta.finished, background, size, mtimeMs, checkedAt: now });
    }
    return true;
  }
}
