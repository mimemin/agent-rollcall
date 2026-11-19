import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import type { OpenCheck } from '../../src/tools/tool';
import { fill, getStrings } from '../../src/view/strings';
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
  lookedFor: ['Claude Code'],
  loaded: true,
  formatIssues: [],
  check: () => ({ canOpen: true }),
  here: () => false,
  ...over,
});

describe('buildViewModel', () => {
  it('turns a tool whose files it did not fully know into a notice, in the language of the user', () => {
    expect(buildViewModel(inputs({ formatIssues: [{ name: 'Claude Code', version: '2.1.400' }, { name: 'Codex' }] })).notices)
      .toEqual([fill(getStrings('en')['notice.format'], 'Claude Code 2.1.400'), fill(getStrings('en')['notice.format'], 'Codex')]);
    expect(buildViewModel(inputs({ locale: 'tr', formatIssues: [{ name: 'Codex' }] })).notices)
      .toEqual([fill(getStrings('tr')['notice.format'], 'Codex')]);
    expect(buildViewModel(inputs()).notices).toEqual([]);
  });

  it('sorts the records by the remembered order, then by start time', () => {
    const records = [
      record('a', { startedAt: 3 }),
      record('b', { startedAt: 1 }),
      record('c', { startedAt: 2 }),
    ];

    const model = buildViewModel(inputs({ records, order: ['claude-code:a'] }));

    expect(model.records.map((r) => r.sessionId)).toEqual(['a', 'b', 'c']);
  });

  it('lets only the records the check allows be opened, and says why the others cannot', () => {
    const en = getStrings('en');
    const checks: Record<string, OpenCheck> = {
      here: { canOpen: true },
      cli: { canOpen: false, reason: en['open.notVsCodeSession'] },
      other: { canOpen: false, reason: en['open.otherWindow'] },
    };
    const model = buildViewModel(inputs({
      records: [
        record('here', { entrypoint: 'claude-vscode', cwd: '/work/webshop/api' }),
        record('cli', { entrypoint: 'cli', cwd: '/work/webshop' }),
        record('other', { entrypoint: 'claude-vscode', cwd: '/work/other' }),
      ],
      check: (r) => checks[r.sessionId] ?? { canOpen: true },
    }));
    const byId = (sessionId: string) => model.records.find((r) => r.sessionId === sessionId);

    expect(byId('here')?.canOpen).toBe(true);
    expect('cannotOpenReason' in (byId('here') ?? {})).toBe(false);
    expect(byId('cli')).toMatchObject({ canOpen: false, cannotOpenReason: 'This session runs outside VS Code, so it cannot be opened from here.' });
    expect(byId('other')).toMatchObject({ canOpen: false, cannotOpenReason: 'This session belongs to another VS Code window.' });
  });

  it('carries the label a tool gives its open action, and only then', () => {
    const model = buildViewModel(inputs({
      records: [record('side', { entrypoint: 'codex_vscode' }), record('tab', { entrypoint: 'claude-vscode' })],
      check: (r) => (r.sessionId === 'side' ? { canOpen: true, label: 'Open Codex' } : { canOpen: true }),
    }));
    expect(model.records.find((r) => r.sessionId === 'side')).toMatchObject({ canOpen: true, openLabel: 'Open Codex' });
    expect('openLabel' in (model.records.find((r) => r.sessionId === 'tab') ?? {})).toBe(false);
  });

  it('says so when the official extension is missing, in the language of the user', () => {
    const model = buildViewModel(inputs({
      records: [record('here', { entrypoint: 'claude-vscode', cwd: '/work/webshop' })],
      check: () => ({ canOpen: false, reason: fill(getStrings('tr')['open.extensionMissing'], 'Claude Code') }),
      locale: 'tr',
    }));

    expect(model.records[0]).toMatchObject({ canOpen: false, cannotOpenReason: 'Claude Code eklentisi bu pencerede kurulu değil.' });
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

  it('names the tools it looked for, in their order, and none when every tool is off', () => {
    expect(buildViewModel(inputs({ lookedFor: ['Claude Code', 'Codex'] })).lookedFor).toEqual(['Claude Code', 'Codex']);
    expect(buildViewModel(inputs({ lookedFor: [] })).lookedFor).toEqual([]);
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

  it('marks the records this window has open, whether it can open them by a click or not', () => {
    const view = buildViewModel(inputs({
      records: [record('a'), record('b'), record('c')],
      here: (r) => r.sessionId !== 'b',
      check: (r) => (r.sessionId === 'c' ? { canOpen: false, reason: 'no' } : { canOpen: true }),
    }));
    expect(view.records.map((r) => [r.sessionId, r.here])).toEqual([['a', true], ['b', undefined], ['c', true]]);
    expect('here' in (view.records[1] ?? {})).toBe(false);
  });
});
