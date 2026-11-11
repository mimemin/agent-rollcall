// Tracks one session's subagents: `<sessionId>/subagents/agent-<id>.jsonl` and the
// `agent-<id>.meta.json` beside it (docs/design/claude-code-internals.md, "Subagents").
// Undocumented format: a meta file that is missing, unreadable or malformed says nothing, so
// that subagent counts as not finished. Nothing here throws on a malformed file or a missing folder.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { zeroTokens, type TokenTotals } from '../../model/sessionRecord';
import { TranscriptReader } from './transcript';

/** An unfinished subagent whose transcript has not been written for this long is taken as dead. */
export const SUBAGENT_STALE_MS = 30 * 60_000;

export interface SubagentInfo { active: number; total: number; blocking: boolean; tokens: TokenTotals; newestWriteAt?: number }

const TRANSCRIPT = /^agent-(.+)\.jsonl$/;

interface Meta { finished: boolean; requestShape?: string }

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

export class SubagentTracker {
  /** One reader per subagent transcript, kept between refreshes so each reads only what was appended. */
  private readonly readers = new Map<string, TranscriptReader>();
  private queue: Promise<unknown> = Promise.resolve();

  /** `dir` is `<project>/<sessionId>/subagents`. */
  constructor(private readonly dir: string) {}

  /** The subagents as of `now` (epoch ms). Overlapping calls run one after another. */
  refresh(now: number): Promise<SubagentInfo> {
    const next = this.queue.then(() => this.read(now));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async read(now: number): Promise<SubagentInfo> {
    const info: SubagentInfo = { active: 0, total: 0, blocking: false, tokens: zeroTokens() };
    let names: string[];
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      names = entries.filter((e) => e.isFile() && TRANSCRIPT.test(e.name)).map((e) => e.name);
    } catch {
      names = [];
    }

    const present = new Set<string>();
    for (const name of names) {
      const path = join(this.dir, name);
      let modifiedAt: number;
      try {
        modifiedAt = (await stat(path)).mtimeMs;
      } catch {
        continue; // gone since the listing
      }
      present.add(name);
      info.total++;
      if (info.newestWriteAt === undefined || modifiedAt > info.newestWriteAt) info.newestWriteAt = modifiedAt;

      let reader = this.readers.get(name);
      if (reader === undefined) {
        reader = new TranscriptReader(path);
        this.readers.set(name, reader);
      }
      const { tokens } = await reader.refresh();
      info.tokens.input += tokens.input;
      info.tokens.output += tokens.output;
      info.tokens.cacheRead += tokens.cacheRead;
      info.tokens.cacheWrite += tokens.cacheWrite;

      const meta = await readMeta(join(this.dir, name.replace(/\.jsonl$/, '.meta.json')));
      if (meta.finished || now - modifiedAt > SUBAGENT_STALE_MS) continue;
      info.active++;
      if (meta.requestShape !== 'background') info.blocking = true;
    }

    for (const name of [...this.readers.keys()]) {
      if (!present.has(name)) this.readers.delete(name);
    }
    return info;
  }
}
