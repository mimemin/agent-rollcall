import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClosedSessions, GRACE_MS, MAX_AGE_MS, TOUCH_MS, type RememberedSession } from '../../src/tools/claude/closedSessions';

const START = Date.UTC(2026, 10, 12, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A storage that keeps what was last set, like a workspace memento. */
function memory(initial?: unknown): { get(): unknown; set(sessions: RememberedSession[]): void; writes: RememberedSession[][] } {
  let value = initial;
  const writes: RememberedSession[][] = [];
  return {
    get: () => value,
    set: (sessions) => { value = sessions; writes.push(sessions); },
    writes,
  };
}

const ids = (sessions: { sessionId: string }[]): string[] => sessions.map((s) => s.sessionId).sort();

let made: ClosedSessions[] = [];
const open = (storage: ReturnType<typeof memory>): ClosedSessions => {
  const closed = new ClosedSessions({ storage });
  made.push(closed);
  return closed;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  for (const c of made) c.dispose();
  made = [];
  vi.useRealTimers();
});

describe('ClosedSessions', () => {
  it('lists the sessions the last run left behind, and nothing that is not one', () => {
    const storage = memory([
      { sessionId: id(1), startedAt: START - 5000, lastLiveAt: START - 1000 },
      { sessionId: id(2), lastLiveAt: START - 2000 },
      { sessionId: '../evil', lastLiveAt: START - 1000 },
      { sessionId: id(3) },
      { sessionId: id(4), lastLiveAt: 'yesterday' },
      'text', null,
      { sessionId: id(1), lastLiveAt: START - 500 },
    ]);

    const closed = open(storage).closed();

    expect(closed).toEqual([
      { sessionId: id(1), startedAt: START - 5000, lastLiveAt: START - 1000 },
      { sessionId: id(2), lastLiveAt: START - 2000 },
    ]);
  });

  it('starts empty when nothing or something else is stored', () => {
    expect(open(memory()).closed()).toEqual([]);
    expect(open(memory({ sessionId: id(1) })).closed()).toEqual([]);
    expect(open(memory('[]')).closed()).toEqual([]);
  });

  it('forgets a session last seen more than seven days ago', () => {
    const storage = memory([
      { sessionId: id(1), lastLiveAt: START - MAX_AGE_MS - 1000 },
      { sessionId: id(2), lastLiveAt: START - 6 * DAY },
    ]);
    const closed = open(storage);

    expect(ids(closed.closed())).toEqual([id(2)]);

    vi.setSystemTime(START + 2 * DAY);
    closed.observe([]);

    expect(closed.closed()).toEqual([]);
    expect(storage.writes.at(-1)).toEqual([]);
  });

  it('stops listing a session that runs again, and says so once', () => {
    const storage = memory([{ sessionId: id(1), lastLiveAt: START - 1000 }, { sessionId: id(2), lastLiveAt: START - 1000 }]);
    const closed = open(storage);
    const changes = vi.fn();
    closed.onDidChange(changes);

    closed.observe([{ sessionId: id(1), startedAt: START - 9000 }]);
    closed.observe([{ sessionId: id(1), startedAt: START - 9000 }]);

    expect(ids(closed.closed())).toEqual([id(2)]);
    expect(changes).toHaveBeenCalledTimes(1);
    // Both stay remembered for the next run: one is live, the other still closed.
    expect(ids(storage.get() as RememberedSession[])).toEqual([id(1), id(2)]);
  });

  it('remembers the live sessions for the next run', () => {
    const storage = memory();
    const first = open(storage);

    first.observe([{ sessionId: id(1), startedAt: START - 9000 }, { sessionId: id(2) }]);

    expect(first.closed()).toEqual([]);
    first.dispose();
    vi.setSystemTime(START + 60_000);
    expect(open(storage).closed()).toEqual([
      { sessionId: id(1), startedAt: START - 9000, lastLiveAt: START },
      { sessionId: id(2), lastLiveAt: START },
    ]);
  });

  it('forgets a session that ends while the window keeps running, after a grace period', () => {
    const storage = memory();
    const closed = open(storage);
    closed.observe([{ sessionId: id(1) }, { sessionId: id(2) }]);

    closed.observe([{ sessionId: id(2) }]);

    // Not shown as closed in this run, and not forgotten yet either.
    expect(closed.closed()).toEqual([]);
    expect(ids(storage.writes.at(-1) ?? [])).toEqual([id(1), id(2)]);
    vi.advanceTimersByTime(GRACE_MS);
    expect(ids(storage.writes.at(-1) ?? [])).toEqual([id(2)]);
    expect(closed.closed()).toEqual([]);
  });

  it('keeps every session when they all end together and the window goes with them', () => {
    const storage = memory();
    const closed = open(storage);
    closed.observe([{ sessionId: id(1) }, { sessionId: id(2) }]);

    closed.observe([]);
    closed.dispose();
    vi.advanceTimersByTime(GRACE_MS * 3);

    expect(ids(open(storage).closed())).toEqual([id(1), id(2)]);
  });

  it('keeps a session that comes back within the grace period', () => {
    const storage = memory();
    const closed = open(storage);
    closed.observe([{ sessionId: id(1) }]);

    closed.observe([]);
    vi.advanceTimersByTime(GRACE_MS / 2);
    closed.observe([{ sessionId: id(1) }]);
    vi.advanceTimersByTime(GRACE_MS * 2);

    expect(ids(storage.writes.at(-1) ?? [])).toEqual([id(1)]);
  });

  it('removes a dismissed session for good', () => {
    const storage = memory([{ sessionId: id(1), lastLiveAt: START - 1000 }, { sessionId: id(2), lastLiveAt: START - 1000 }]);
    const closed = open(storage);
    const changes = vi.fn();
    closed.onDidChange(changes);

    closed.dismiss(id(1));
    closed.dismiss(id(9));

    expect(ids(closed.closed())).toEqual([id(2)]);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(ids(storage.writes.at(-1) ?? [])).toEqual([id(2)]);
    closed.dispose();
    expect(ids(open(storage).closed())).toEqual([id(2)]);
  });

  it('writes only when the list changes, or once a minute to keep the last-seen time fresh', () => {
    const storage = memory();
    const closed = open(storage);

    closed.observe([{ sessionId: id(1) }]);
    vi.setSystemTime(START + 20_000);
    closed.observe([{ sessionId: id(1) }]);
    closed.observe([{ sessionId: id(1) }]);

    expect(storage.writes).toHaveLength(1);

    vi.setSystemTime(START + 61_000);
    closed.observe([{ sessionId: id(1) }]);

    expect(storage.writes).toHaveLength(2);
    expect(storage.writes.at(-1)).toEqual([{ sessionId: id(1), lastLiveAt: START + 61_000 }]);
  });

  it('ignores a session id that could not be part of a file name', () => {
    const storage = memory();
    const closed = open(storage);

    closed.observe([{ sessionId: 'a/b' }, { sessionId: id(1) }]);

    expect(ids(storage.writes.at(-1) ?? [])).toEqual([id(1)]);
  });

  it('changes nothing after it is disposed, and survives a storage that throws', () => {
    const storage = memory([{ sessionId: id(1), lastLiveAt: START - 1000 }]);
    const closed = open(storage);
    closed.dispose();

    closed.observe([{ sessionId: id(2) }]);
    closed.dismiss(id(1));

    expect(storage.writes).toEqual([]);

    const broken = new ClosedSessions({ storage: { get: () => { throw new Error('no storage'); }, set: () => { throw new Error('no storage'); } } });
    made.push(broken);
    expect(broken.closed()).toEqual([]);
    expect(() => broken.observe([{ sessionId: id(1) }])).not.toThrow();
  });
});

describe('ClosedSessions, review findings', () => {
  it('keeps the last-seen time of a quiet session fresh by itself', () => {
    const storage = memory();
    const closed = open(storage);
    closed.observe([{ sessionId: id(1) }]);

    // Nothing is observed again: an idle session publishes no change for hours.
    vi.advanceTimersByTime(3 * TOUCH_MS + 1000);

    expect(storage.writes.at(-1)).toEqual([{ sessionId: id(1), lastLiveAt: START + 3 * TOUCH_MS }]);
  });

  it('does not refresh a session that stopped being listed', () => {
    const storage = memory();
    const closed = open(storage);
    closed.observe([{ sessionId: id(1) }, { sessionId: id(2) }]);
    closed.observe([{ sessionId: id(2) }]);
    closed.dispose();
    const before = storage.writes.length;

    vi.advanceTimersByTime(3 * TOUCH_MS);

    expect(storage.writes).toHaveLength(before);
  });

  it('stops listing a closed session that runs somewhere this window cannot open, without remembering it as live', () => {
    const storage = memory([{ sessionId: id(1), lastLiveAt: START - 1000 }, { sessionId: id(2), lastLiveAt: START - 1000 }]);
    const closed = open(storage);

    closed.observe([], [id(1)]);

    expect(ids(closed.closed())).toEqual([id(2)]);
    expect(ids(storage.get() as RememberedSession[])).toEqual([id(2)]);
  });

  it('writes the live sessions first, so a long list never costs them', () => {
    const old = Array.from({ length: 250 }, (_, n) => ({ sessionId: id(1000 + n), lastLiveAt: START - 1000 }));
    const storage = memory(old);
    const closed = open(storage);

    closed.observe([{ sessionId: id(1) }]);
    closed.dispose();

    expect(ids(open(storage).closed())).toContain(id(1));
  });
});
