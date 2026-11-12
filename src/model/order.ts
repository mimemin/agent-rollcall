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

/**
 * The order to remember after the user reordered the cards: `displayedIds` (every record, cards and
 * idle ones, as shown) with the slots of the cards in `newCardOrder` refilled in that new order.
 * Idle ids keep their slots, so an idle session returns to its place when it becomes active again.
 * Ids of `newCardOrder` that are not shown cards are ignored, a repeated id counts once, and a card
 * missing from `newCardOrder` keeps its slot. Returns a new array; the inputs are not changed.
 */
export function mergeCardOrder(displayedIds: string[], cardIds: string[], newCardOrder: string[]): string[] {
  const shown = new Set(displayedIds);
  const cards = new Set(cardIds.filter((id) => shown.has(id)));
  const moved = [...new Set(newCardOrder.filter((id) => cards.has(id)))];
  const slots = new Set(moved);
  let next = 0;
  return displayedIds.map((id) => (slots.has(id) ? moved[next++] ?? id : id));
}

/** The source of a record id `<source>:<session id>`: everything before the first colon, or the whole id when it has none. */
export function sourceOf(id: string): string {
  const colon = id.indexOf(':');
  return colon === -1 ? id : id.slice(0, colon);
}

/**
 * The order to store after a reorder: `newOrder` (the displayed ids, as `mergeCardOrder` gives them), then the
 * `stored` ids of every source with no id in `newOrder`, in their stored order. A source that shows nothing (its
 * tool is off, or finds no session) so keeps its order for when it shows again; the stored ids of a displayed
 * source are replaced by `newOrder`, so those of its ended sessions go. Returns a new array; the inputs are not changed.
 */
export function keepUnshownSources(newOrder: string[], stored: string[]): string[] {
  const shown = new Set(newOrder.map(sourceOf));
  return [...newOrder, ...stored.filter((id) => !shown.has(sourceOf(id)))];
}

/** States in which the session waits for the user: also a question they saw and left unanswered. */
export function needsYou(state: SessionState): boolean {
  return state === 'waitingForYou' || state === 'yourTurn' || state === 'unanswered';
}

/** States shown as a card: everything except idle. A closed session keeps its card. */
export function isCard(state: SessionState): boolean {
  return state !== 'idle';
}

/** States of a session that is running and not idle: what the status bar counts. */
export function isActive(state: SessionState): boolean {
  return state !== 'idle' && state !== 'closed';
}
