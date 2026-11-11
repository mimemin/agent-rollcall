// Token totals of finished subagent transcripts, kept between runs so a restart does not read
// a gigabyte of finished work again. The file holds numbers and hashes only: an entry is keyed
// by the SHA-256 of the transcript's absolute path, and no path, title or text is written.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import type { TokenTotals } from '../../model/sessionRecord';

export interface TokenCacheEntry { size: number; mtimeMs: number; tokens: TokenTotals }

/** An entry whose file was not looked up or stored for this long is dropped on load. */
const MAX_UNSEEN_MS = 30 * 24 * 60 * 60_000;
/** A hit refreshes an entry's seen time only when it is older than this, so plain reads rarely dirty the file. */
const SEEN_RESOLUTION_MS = 24 * 60 * 60_000;
const VERSION = 1;
const HASH = /^[0-9a-f]{64}$/;

interface Stored extends TokenCacheEntry { seenAt: number }

const keyOf = (path: string): string => createHash('sha256').update(path, 'utf8').digest('hex');
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A stored entry, or undefined when any field is missing or of the wrong type. */
function parseEntry(raw: unknown): Stored | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const e = raw as Record<string, unknown>;
  const t = e.tokens as Record<string, unknown> | null | undefined;
  if (!isCount(e.size) || !isCount(e.mtimeMs) || !isCount(e.seenAt) || typeof t !== 'object' || t === null) return undefined;
  if (!isCount(t.input) || !isCount(t.output) || !isCount(t.cacheRead) || !isCount(t.cacheWrite)) return undefined;
  return {
    size: e.size, mtimeMs: e.mtimeMs, seenAt: e.seenAt,
    tokens: { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite },
  };
}

export class TokenCache {
  private readonly entries = new Map<string, Stored>();
  private dirty = false;
  /** Writes run one after another, so a late write never replaces a newer one. */
  private writes: Promise<void> = Promise.resolve();

  /** `file` undefined keeps the cache in memory only. */
  constructor(private readonly file?: string) {}

  /** Reads the file. A missing or corrupt file is an empty cache; this never throws. */
  async load(): Promise<void> {
    if (this.file === undefined) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const { version, entries } = parsed as Record<string, unknown>;
    if (version !== VERSION || typeof entries !== 'object' || entries === null) return;
    const oldest = Date.now() - MAX_UNSEEN_MS;
    for (const [key, raw] of Object.entries(entries)) {
      const entry = HASH.test(key) ? parseEntry(raw) : undefined;
      if (entry === undefined || entry.seenAt < oldest) {
        this.dirty = true; // dropped: the next write leaves it out
        continue;
      }
      if (!this.entries.has(key)) this.entries.set(key, entry);
    }
  }

  /** The totals stored for `path`, when the file still has the same size and mtime. */
  get(path: string, size: number, mtimeMs: number): TokenTotals | undefined {
    const entry = this.entries.get(keyOf(path));
    if (entry === undefined || entry.size !== size || entry.mtimeMs !== mtimeMs) return undefined;
    const now = Date.now();
    if (now - entry.seenAt > SEEN_RESOLUTION_MS) {
      entry.seenAt = now;
      this.dirty = true;
    }
    return { ...entry.tokens };
  }

  set(path: string, size: number, mtimeMs: number, tokens: TokenTotals): void {
    this.entries.set(keyOf(path), { size, mtimeMs, tokens: { ...tokens }, seenAt: Date.now() });
    this.dirty = true;
  }

  /** Writes a temp file and renames it over the cache file. Nothing to write, or no file: does nothing. Never rejects. */
  flush(): Promise<void> {
    this.writes = this.writes.then(() => this.write());
    return this.writes;
  }

  private async write(): Promise<void> {
    if (this.file === undefined || !this.dirty) return;
    this.dirty = false;
    const text = JSON.stringify({ version: VERSION, entries: Object.fromEntries(this.entries) });
    const temp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, text, 'utf8');
      await rename(temp, this.file);
    } catch {
      this.dirty = true; // try again at the next flush
      await unlink(temp).catch(() => undefined);
    }
  }
}
