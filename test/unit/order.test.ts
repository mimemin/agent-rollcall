import { describe, expect, it } from 'vitest';
import { isCard, moveId, needsYou, sortRecords } from '../../src/model/order';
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
    ['idle', false, false],
  ])('%s: needsYou %s, isCard %s', (state, needs, card) => {
    expect(needsYou(state)).toBe(needs);
    expect(isCard(state)).toBe(card);
  });
});
