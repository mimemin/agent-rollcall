import { describe, expect, it } from 'vitest';
import { isActive, isCard, keepUnshownSources, mergeCardOrder, moveId, needsYou, sortRecords, sourceOf } from '../../src/model/order';
import type { SessionState } from '../../src/model/sessionRecord';

const ids = (records: { id: string }[]): string[] => records.map((r) => r.id);

describe('sortRecords', () => {
  it('keeps the remembered order and appends new sessions by start time', () => {
    expect(sortRecords([{ id: 'c', startedAt: 1 }, { id: 'a', startedAt: 3 }, { id: 'b', startedAt: 2 }], ['a']).map((r) => r.id)).toEqual(['a', 'c', 'b']);
  });

  it('follows the remembered order even against start time', () => {
    const records = [{ id: 'a', startedAt: 1 }, { id: 'b', startedAt: 2 }, { id: 'c', startedAt: 3 }];
    expect(ids(sortRecords(records, ['c', 'a', 'b']))).toEqual(['c', 'a', 'b']);
  });

  it('skips remembered ids that have no record', () => {
    expect(ids(sortRecords([{ id: 'b', startedAt: 2 }, { id: 'a', startedAt: 1 }], ['gone', 'b', 'also-gone']))).toEqual(['b', 'a']);
  });

  it('puts sessions with an unknown start time last, ties broken by id', () => {
    const records = [{ id: 'z' }, { id: 'y', startedAt: 5 }, { id: 'x' }, { id: 'w', startedAt: 5 }, { id: 'v', startedAt: 1 }];
    expect(ids(sortRecords(records, []))).toEqual(['v', 'w', 'y', 'x', 'z']);
  });

  it('places a remembered id once even when the order repeats it', () => {
    expect(ids(sortRecords([{ id: 'a' }, { id: 'b' }], ['b', 'a', 'b']))).toEqual(['b', 'a']);
  });

  it('does not change the input array and keeps the record objects', () => {
    const records = [{ id: 'b', startedAt: 2, state: 'working' }, { id: 'a', startedAt: 1, state: 'idle' }];
    const copy = [...records];
    const sorted = sortRecords(records, []);
    expect(records).toEqual(copy);
    expect(sorted[0]).toBe(records[1]);
  });

  it('returns an empty list for no records', () => {
    expect(sortRecords([], ['a'])).toEqual([]);
  });
});

describe('moveId', () => {
  it('moves an id before another, or to the end', () => {
    expect(moveId(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveId(['a', 'b', 'c'], 'a', undefined)).toEqual(['b', 'c', 'a']);
  });

  it('moves an id forward before a later one', () => {
    expect(moveId(['a', 'b', 'c', 'd'], 'a', 'd')).toEqual(['b', 'c', 'a', 'd']);
  });

  it('inserts an id that was not in the order yet', () => {
    expect(moveId(['a', 'b'], 'n', 'b')).toEqual(['a', 'n', 'b']);
    expect(moveId(['a', 'b'], 'n', undefined)).toEqual(['a', 'b', 'n']);
  });

  it('moves to the end when the target is not in the order', () => {
    expect(moveId(['a', 'b', 'c'], 'a', 'missing')).toEqual(['b', 'c', 'a']);
  });

  it('leaves the order alone when an id is moved before itself', () => {
    expect(moveId(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c']);
  });

  it('does not change the input array', () => {
    const order = ['a', 'b', 'c'];
    moveId(order, 'c', 'a');
    expect(order).toEqual(['a', 'b', 'c']);
  });
});

describe('needsYou and isCard', () => {
  it.each<[SessionState, boolean, boolean]>([
    ['working', false, true],
    ['waitingOnSubagents', false, true],
    ['waitingOnBackground', false, true],
    ['waitingForYou', true, true],
    ['yourTurn', true, true],
    ['unanswered', true, true],
    ['idle', false, false],
  ])('%s: needsYou %s, isCard %s', (state, needs, card) => {
    expect(needsYou(state)).toBe(needs);
    expect(isCard(state)).toBe(card);
  });
});

describe('mergeCardOrder', () => {
  // Displayed: card a, idle i1, card b, idle i2, card c.
  const displayed = ['a', 'i1', 'b', 'i2', 'c'];
  const cardIds = ['a', 'b', 'c'];

  it('puts the new card order into the card slots and keeps idle ids in their slots', () => {
    expect(mergeCardOrder(displayed, cardIds, ['c', 'a', 'b'])).toEqual(['c', 'i1', 'a', 'i2', 'b']);
    expect(mergeCardOrder(displayed, cardIds, ['b', 'c', 'a'])).toEqual(['b', 'i1', 'c', 'i2', 'a']);
  });

  it('ignores ids it does not know as cards, idle ones included', () => {
    expect(mergeCardOrder(displayed, cardIds, ['ghost', 'c', 'i1', 'a', 'b'])).toEqual(['c', 'i1', 'a', 'i2', 'b']);
  });

  it('keeps cards missing from the message in their place', () => {
    expect(mergeCardOrder(displayed, cardIds, ['c', 'a'])).toEqual(['c', 'i1', 'b', 'i2', 'a']);
    expect(mergeCardOrder(displayed, cardIds, [])).toEqual(displayed);
  });

  it('uses a repeated id once', () => {
    expect(mergeCardOrder(displayed, cardIds, ['c', 'c', 'a', 'b'])).toEqual(['c', 'i1', 'a', 'i2', 'b']);
  });

  it('lets an idle session return to its remembered slot when it becomes active again', () => {
    const order = mergeCardOrder(displayed, cardIds, ['c', 'a', 'b']);
    const records = order.map((id) => ({ id }));

    // i1 turns active: sorting by the stored order puts it back between c and a.
    expect(sortRecords(records, order).map((r) => r.id)).toEqual(['c', 'i1', 'a', 'i2', 'b']);
  });

  it('does not change its inputs', () => {
    const shown = [...displayed];
    const moved = ['c', 'a', 'b'];
    mergeCardOrder(shown, cardIds, moved);
    expect(shown).toEqual(displayed);
    expect(moved).toEqual(['c', 'a', 'b']);
  });
});

describe('keepUnshownSources', () => {
  it('keeps the stored ids of a source with no displayed record, after the new order and in their stored order', () => {
    const stored = ['codex:b', 'claude-code:x', 'codex:a', 'claude-code:y'];

    expect(keepUnshownSources(['claude-code:y', 'claude-code:x'], stored))
      .toEqual(['claude-code:y', 'claude-code:x', 'codex:b', 'codex:a']);
  });

  it('drops the stored ids of a displayed source that are not displayed, as before', () => {
    const stored = ['claude-code:gone', 'claude-code:x', 'claude-code:y'];

    expect(keepUnshownSources(['claude-code:y', 'claude-code:x'], stored)).toEqual(['claude-code:y', 'claude-code:x']);
  });

  it('leaves the new order unchanged when nothing is stored', () => {
    expect(keepUnshownSources(['claude-code:y', 'codex:x'], [])).toEqual(['claude-code:y', 'codex:x']);
  });

  it('takes the source of an id as the text before its first colon', () => {
    expect(sourceOf('codex:a:b')).toBe('codex');
    expect(sourceOf('plain')).toBe('plain');
  });
});

describe('isActive', () => {
  it('counts every running session that is not idle, and never a closed one', () => {
    expect((['working', 'waitingOnSubagents', 'waitingOnBackground', 'waitingForYou', 'yourTurn'] as const).every(isActive)).toBe(true);
    expect(isActive('unanswered')).toBe(true);
    expect(isActive('idle')).toBe(false);
    expect(isActive('closed')).toBe(false);
    // A closed session still has a card, and needs nobody.
    expect(isCard('closed')).toBe(true);
    expect(needsYou('closed')).toBe(false);
  });
});
