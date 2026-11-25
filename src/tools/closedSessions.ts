// Which sessions this window had open, remembered across a reload or restart of the window.
//
// A reload or a shutdown ends session processes, and a tool may start a restored session again only
// when the user goes back to it. Until then the session is not live and would have no card. This list
// is what brings its card back, as a "closed" one: the sessions that were live in this window when it
// last ran and have not started again since. Each tool keeps its own list and decides which of them
// get a card.
//
// It holds session ids and timestamps only, never a path, a title or any text; the card's content
// is read from the session's own files. It is kept per window (VS Code's workspace storage).
import type { Disposable } from '../sources/sessionSource';

export interface RememberedSession { sessionId: string; startedAt?: number; lastLiveAt: number }

/** Where the list is kept: a workspace memento in the extension, a plain object in tests. */
export interface RememberedStorage {
  get(): unknown;
  set(sessions: RememberedSession[]): void;
}

export interface ClosedSessionsOptions {
  storage: RememberedStorage;
  now?(): number;
}

/**
 * A session that stops being live is forgotten only after this long. When the window itself goes
 * down, its sessions all end within moments and the extension with them, so the removal never
 * happens and they are still remembered at the next start.
 */
export const GRACE_MS = 10_000;
/** A closed session nobody reopened or dismissed is forgotten after this long. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** The stored last-seen time of a live session is refreshed this often, also while nothing about it changes. */
export const TOUCH_MS = 60_000;
const MAX_REMEMBERED = 200;

/** A session id as the tools write it (a UUID or the like): it becomes part of a file or folder name. */
const PLAIN_ID = /^[A-Za-z0-9_-]{1,128}$/;

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The stored list with every wrong-shaped entry dropped; the first entry of a session id wins. */
function parse(raw: unknown): RememberedSession[] {
  if (!Array.isArray(raw)) return [];
  const sessions = new Map<string, RememberedSession>();
  for (const item of raw.slice(0, MAX_REMEMBERED) as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { sessionId, startedAt, lastLiveAt } = item as Record<string, unknown>;
    if (typeof sessionId !== 'string' || !PLAIN_ID.test(sessionId) || !isTime(lastLiveAt) || sessions.has(sessionId)) continue;
    sessions.set(sessionId, isTime(startedAt) ? { sessionId, startedAt, lastLiveAt } : { sessionId, lastLiveAt });
  }
  return [...sessions.values()];
}

export class ClosedSessions {
  private readonly storage: RememberedStorage;
  private readonly now: () => number;
  /** Left by the last run and not live again: the sessions shown as closed. */
  private readonly ghosts = new Map<string, RememberedSession>();
  /** Live in this run, and the ones that stopped being live within the grace period. */
  private readonly live = new Map<string, RememberedSession>();
  /** The pending removal of each session that stopped being live. */
  private readonly leaving = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  /** The ids last written (or read), and when: a write happens when they differ or the times went stale. */
  private storedIds = '';
  private storedAt = 0;
  /** Refreshes the last-seen times: an idle session publishes no change for hours. */
  private touchTimer?: ReturnType<typeof setInterval>;
  private disposed = false;

  constructor(options: ClosedSessionsOptions) {
    this.storage = options.storage;
    this.now = options.now?.bind(options) ?? Date.now;
    let stored: RememberedSession[] = [];
    try {
      stored = parse(this.storage.get());
    } catch {
      // Storage that cannot be read is an empty list.
    }
    this.storedIds = this.idsOf(stored);
    this.storedAt = this.now();
    const oldest = this.now() - MAX_AGE_MS;
    for (const session of stored) if (session.lastLiveAt >= oldest) this.ghosts.set(session.sessionId, session);
  }

  /** The sessions of the last run that have not started again, been dismissed or grown too old. */
  closed(): RememberedSession[] {
    const oldest = this.now() - MAX_AGE_MS;
    return [...this.ghosts.values()].filter((s) => s.lastLiveAt >= oldest).map((s) => ({ ...s }));
  }

  /**
   * Takes the sessions this window can open that run now (call it whenever the records change). One
   * that was closed runs again; one that is no longer listed is forgotten after the grace period.
   * `running` names every session that runs, also where this window cannot open it (another
   * program, another folder): such a session is not closed either, and is not remembered.
   */
  observe(liveNow: { sessionId: string; startedAt?: number }[], running: string[] = []): void {
    if (this.disposed) return;
    if (this.touchTimer === undefined) {
      this.touchTimer = setInterval(() => this.touch(), TOUCH_MS);
      this.touchTimer.unref();
    }
    const now = this.now();
    let revived = false;
    const listed = new Set<string>();
    for (const { sessionId, startedAt } of liveNow) {
      if (!PLAIN_ID.test(sessionId)) continue;
      listed.add(sessionId);
      revived = this.ghosts.delete(sessionId) || revived;
      clearTimeout(this.leaving.get(sessionId));
      this.leaving.delete(sessionId);
      this.live.set(sessionId, isTime(startedAt) ? { sessionId, startedAt, lastLiveAt: now } : { sessionId, lastLiveAt: now });
    }
    for (const sessionId of running) revived = this.ghosts.delete(sessionId) || revived;
    for (const sessionId of this.live.keys()) {
      if (listed.has(sessionId) || this.leaving.has(sessionId)) continue;
      this.leaving.set(sessionId, setTimeout(() => this.forget(sessionId), GRACE_MS));
    }
    const expired = this.expire(now);
    this.persist();
    if (revived || expired) this.fire();
  }

  /** Forgets a closed session: its card is gone for good. */
  dismiss(sessionId: string): void {
    if (this.disposed || !this.ghosts.delete(sessionId)) return;
    this.persist();
    this.fire();
  }

  /** Fires when the list of closed sessions changed. */
  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Stops every pending removal: what is remembered now stays remembered. */
  dispose(): void {
    this.disposed = true;
    clearInterval(this.touchTimer);
    for (const timer of this.leaving.values()) clearTimeout(timer);
    this.leaving.clear();
    this.listeners.clear();
  }

  /** Stamps every session still listed with the time now and writes the list. */
  private touch(): void {
    if (this.disposed) return;
    const now = this.now();
    let touched = false;
    for (const [sessionId, session] of this.live) {
      if (this.leaving.has(sessionId)) continue;
      session.lastLiveAt = now;
      touched = true;
    }
    if (touched) this.persist(true);
  }

  private forget(sessionId: string): void {
    this.leaving.delete(sessionId);
    if (this.disposed) return;
    this.live.delete(sessionId);
    this.persist();
  }

  /** Drops the closed sessions that grew too old. True when one was dropped. */
  private expire(now: number): boolean {
    let dropped = false;
    for (const [sessionId, session] of this.ghosts) {
      if (session.lastLiveAt < now - MAX_AGE_MS) dropped = this.ghosts.delete(sessionId) || dropped;
    }
    return dropped;
  }

  private idsOf(sessions: RememberedSession[]): string {
    return sessions.map((s) => s.sessionId).sort().join(' ');
  }

  /**
   * Writes the live and the closed sessions when their ids changed, or to refresh stale times. The
   * live ones come first: a list cut at its limit when read back loses old closed sessions, not them.
   */
  private persist(force = false): void {
    const sessions = [...this.live.values(), ...this.ghosts.values()];
    const ids = this.idsOf(sessions);
    const now = this.now();
    if (!force && ids === this.storedIds && (this.live.size === 0 || now - this.storedAt < TOUCH_MS)) return;
    try {
      this.storage.set(sessions.map((s) => ({ ...s })));
      this.storedIds = ids;
      this.storedAt = now;
    } catch {
      // Tried again at the next change.
    }
  }

  private fire(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One listener's fault never stops the others.
      }
    }
  }
}
