import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { getStrings } from '../../src/view/strings';
import { buildViewModel, needsYouCount, readPreviewDelay, readViewMode } from '../../src/view/viewModel';

const record = (sessionId: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `claude-code:${sessionId}`,
  source: 'claude-code',
  sessionId,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  title: `webshop ${sessionId}`,
  ...over,
});

const inputs = (over: Partial<Parameters<typeof buildViewModel>[0]> = {}): Parameters<typeof buildViewModel>[0] => ({
  records: [],
  order: [],
  viewMode: 'auto',
  previewDelayMs: 350,
  locale: 'en',
  now: 5_000,
  homeFound: true,
  loaded: true,
  ...over,
});

describe('buildViewModel', () => {
  it('sorts the records by the remembered order, then by start time', () => {
    const records = [
      record('a', { startedAt: 3 }),
      record('b', { startedAt: 1 }),
      record('c', { startedAt: 2 }),
    ];

    const model = buildViewModel(inputs({ records, order: ['claude-code:a'] }));

    expect(model.records.map((r) => r.sessionId)).toEqual(['a', 'b', 'c']);
  });

  it('marks every record as not openable, with no reason yet', () => {
    const model = buildViewModel(inputs({ records: [record('a'), record('b')] }));

    expect(model.records.every((r) => r.canOpen === false && r.cannotOpenReason === undefined)).toBe(true);
    expect(model.records.every((r) => !('cannotOpenReason' in r))).toBe(true);
  });

  it('does not change the records it is given', () => {
    const records = [record('b', { startedAt: 2 }), record('a', { startedAt: 1 })];
    const before = structuredClone(records);

    buildViewModel(inputs({ records }));

    expect(records).toEqual(before);
  });

  it('carries the locale, its strings, the time and whether the Claude home was found', () => {
    const model = buildViewModel(inputs({ locale: 'tr-TR', now: 42, homeFound: false }));

    expect(model.locale).toBe('tr-TR');
    expect(model.strings).toEqual(getStrings('tr-TR'));
    expect(model.now).toBe(42);
    expect(model.homeFound).toBe(false);
  });

  it('says whether the sessions have been read once', () => {
    expect(buildViewModel(inputs({ loaded: false })).loaded).toBe(false);
    expect(buildViewModel(inputs({ loaded: true })).loaded).toBe(true);
  });

  it('passes the view mode and preview delay settings through, validated', () => {
    const model = buildViewModel(inputs({ viewMode: 'rows', previewDelayMs: 500 }));

    expect(model.viewMode).toBe('rows');
    expect(model.previewDelayMs).toBe(500);
  });
});

describe('readViewMode', () => {
  it('accepts the three modes and falls back to auto', () => {
    expect(readViewMode('auto')).toBe('auto');
    expect(readViewMode('cards')).toBe('cards');
    expect(readViewMode('rows')).toBe('rows');
    expect(readViewMode('grid')).toBe('auto');
    expect(readViewMode(undefined)).toBe('auto');
    expect(readViewMode(3)).toBe('auto');
  });
});

describe('readPreviewDelay', () => {
  it('accepts a finite, non-negative number and falls back to 350', () => {
    expect(readPreviewDelay(0)).toBe(0);
    expect(readPreviewDelay(800)).toBe(800);
    expect(readPreviewDelay(-1)).toBe(350);
    expect(readPreviewDelay(Number.NaN)).toBe(350);
    expect(readPreviewDelay('500')).toBe(350);
    expect(readPreviewDelay(undefined)).toBe(350);
  });
});

describe('needsYouCount', () => {
  it('counts the sessions waiting for the user or whose turn it is', () => {
    const records = [
      record('a', { state: 'waitingForYou' }),
      record('b', { state: 'yourTurn' }),
      record('c', { state: 'working' }),
      record('d', { state: 'idle' }),
      record('e', { state: 'waitingOnSubagents' }),
    ];

    expect(needsYouCount(records)).toBe(2);
  });
});
