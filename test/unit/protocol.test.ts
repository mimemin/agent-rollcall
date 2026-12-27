import { describe, expect, it } from 'vitest';
import { parseWebviewMessage } from '../../src/webview/protocol';

describe('parseWebviewMessage', () => {
  it('accepts every message the webview sends', () => {
    const messages = [
      { type: 'ready' },
      { type: 'open', id: 'claude-code:a' },
      { type: 'markSeen', id: 'claude-code:a' },
      { type: 'copyName', id: 'claude-code:a' },
      { type: 'reorder', ids: ['claude-code:a', 'claude-code:b'] },
    ];

    for (const message of messages) expect(parseWebviewMessage(message)).toEqual(message);
  });

  it('keeps only the known fields', () => {
    expect(parseWebviewMessage({ type: 'open', id: 'claude-code:a', extra: 1 })).toEqual({ type: 'open', id: 'claude-code:a' });
  });

  it('refuses anything else', () => {
    const junk: unknown[] = [
      undefined, null, 'ready', 3, [], {},
      { type: 'launch' },
      { type: 'open' },
      { type: 'open', id: 5 },
      { type: 'open', id: '' },
      { type: 'copyName', id: 'x'.repeat(1_000) },
      { type: 'reorder', ids: 'claude-code:a' },
      { type: 'reorder', ids: ['claude-code:a', 7] },
      // The layout is chosen by the command and the setting only; the webview has no such control.
      { type: 'setViewMode', mode: 'rows' },
      { type: 'setViewMode', mode: 'grid' },
    ];

    for (const message of junk) expect(parseWebviewMessage(message), JSON.stringify(message)).toBeUndefined();
  });
});

describe('the dismiss message', () => {
  it('is accepted with a record id and nothing else', () => {
    expect(parseWebviewMessage({ type: 'dismiss', id: 'claude-code:a', extra: 1 })).toEqual({ type: 'dismiss', id: 'claude-code:a' });
    expect(parseWebviewMessage({ type: 'dismiss' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'dismiss', id: 7 })).toBeUndefined();
  });
});

describe('the show-others message', () => {
  it('takes a boolean and nothing else', () => {
    expect(parseWebviewMessage({ type: 'showOthers', value: true, extra: 1 })).toEqual({ type: 'showOthers', value: true });
    expect(parseWebviewMessage({ type: 'showOthers', value: false })).toEqual({ type: 'showOthers', value: false });
    expect(parseWebviewMessage({ type: 'showOthers' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'showOthers', value: 'yes' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'switchWindow', key: 'c:/work/webshop', extra: 1 })).toEqual({ type: 'switchWindow', key: 'c:/work/webshop' });
    expect(parseWebviewMessage({ type: 'switchWindow' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'switchWindow', key: '' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'switchWindow', key: 7 })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'switchWindow', key: 'x'.repeat(4097) })).toBeUndefined();
  });
});
