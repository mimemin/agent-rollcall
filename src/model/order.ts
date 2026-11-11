// Card order and the state groups the panel uses. Pure; no file or VS Code access.
// Order depends only on the remembered order and on start time, never on state or activity,
// so cards never move by themselves.
import type { SessionState } from './sessionRecord';

/**
 * Records whose id is in `order` first, in that order; the rest by `startedAt` ascending
 * (unknown last), ties by id. Returns a new array; the input is not changed.
 */
export function sortRecords<T extends { id: string; startedAt?: number }>(records: T[], order: string[]): T[] {
  const rank = new Map<string, number>();
  order.forEach((id, index) => { if (!rank.has(id)) rank.set(id, index); });
  const remembered = records.filter((r) => rank.has(r.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  const rest = records.filter((r) => !rank.has(r.id)).sort(byStartThenId);
  return [...remembered, ...rest];
}

function byStartThenId(a: { id: string; startedAt?: number }, b: { id: string; startedAt?: number }): number {
  if (a.startedAt !== b.startedAt) {
    if (a.startedAt === undefined) return 1;
    if (b.startedAt === undefined) return -1;
    return a.startedAt - b.startedAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * `order` with `id` moved to just before `beforeId`, or to the end when `beforeId` is
 * undefined or not in the order. An id not yet in the order is inserted. Returns a new array.
 */
export function moveId(order: string[], id: string, beforeId: string | undefined): string[] {
  if (beforeId === id) return [...order];
  const without = order.filter((x) => x !== id);
  const at = beforeId === undefined ? -1 : without.indexOf(beforeId);
  if (at < 0) return [...without, id];
  return [...without.slice(0, at), id, ...without.slice(at)];
}

/** States in which the session waits for the user. */
export function needsYou(state: SessionState): boolean {
  return state === 'waitingForYou' || state === 'yourTurn';
}

/** States shown as a card: everything except idle. */
export function isCard(state: SessionState): boolean {
  return state !== 'idle';
}
