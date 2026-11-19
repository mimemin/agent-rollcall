// Which session a side panel of this window holds: read from what VS Code saved of the window, and from a click here.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { claudePanelSession, CLAUDE_PANEL_KEYS } from '../../src/tools/claude/sidePanel';
import { chatViewOwner, CHAT_VIEW_KEY } from '../../src/tools/copilot/chatView';
import { CLICK_GRACE_MS, clickPending, panelSessions } from '../../src/tools/openHere';
import { readWindowState, windowStateDb, WindowStateWatch, WINDOW_STATE_POLL_MS } from '../../src/tools/windowState';
import { hasSqlite } from '../helpers/agentHostDb';

const SESSION = '0a1b2c3d-0000-4000-8000-000000000001';
const panelState = (sessionID: unknown): string => JSON.stringify({ webviewState: JSON.stringify({ isFullEditor: false, sessionID, sessionUpdatedAt: 1 }) });

describe('panelSessions', () => {
  const SAVED_AT = 1_000_000;

  it('takes what VS Code saved', () => {
    expect(panelSessions(['a', 'b'], SAVED_AT, undefined)).toEqual(['a', 'b']);
    expect(panelSessions([], SAVED_AT, undefined)).toEqual([]);
  });

  it('takes the session shown from a card until a save made after the panel took it', () => {
    const click = { sessionId: 'b', at: SAVED_AT + 1 };
    expect(panelSessions(['a'], SAVED_AT, click)).toEqual(['b']);
    expect(clickPending(SAVED_AT, click)).toBe(true);
    // A save in the moments after the click may still hold the session before.
    expect(panelSessions(['a'], click.at + CLICK_GRACE_MS - 1, click)).toEqual(['b']);
    expect(panelSessions(['a'], click.at + CLICK_GRACE_MS, click)).toEqual(['a']);
    expect(clickPending(click.at + CLICK_GRACE_MS, click)).toBe(false);
  });

  it('knows nothing, and keeps no click, without a saved window', () => {
    expect(panelSessions(['a'], undefined, { sessionId: 'b', at: 5 })).toEqual([]);
    expect(clickPending(undefined, { sessionId: 'b', at: 5 })).toBe(false);
    expect(clickPending(SAVED_AT, undefined)).toBe(false);
  });
});

describe('claudePanelSession', () => {
  it('reads the session a Claude Code side panel holds', () => {
    expect(claudePanelSession(panelState(SESSION))).toBe(SESSION);
    expect(CLAUDE_PANEL_KEYS).toEqual(['memento/webviewView.claudeVSCodeSidebar', 'memento/webviewView.claudeVSCodeSidebarSecondary']);
  });

  it.each([
    undefined, '', 'not json', '{}', JSON.stringify({ webviewState: 'not json' }), JSON.stringify({ webviewState: '{}' }),
    panelState(7), panelState(''), panelState('../../etc'), JSON.stringify({ webviewState: { sessionID: SESSION } }),
  ])('reads nothing from %j', (value) => {
    expect(claudePanelSession(value)).toBeUndefined();
  });
});

describe('chatViewOwner', () => {
  const view = (sessionResource: unknown): string => JSON.stringify({ sessionResource, inputText: 'a draft nobody should read' });

  it('reads the agent-host session the Chat view shows, as the agent host names it', () => {
    expect(chatViewOwner(view({ $mid: 1, scheme: 'agent-host-copilotcli', path: '/host-session-1', external: 'agent-host-copilotcli:/host-session-1' })))
      .toBe('copilotcli:/host-session-1');
    expect(CHAT_VIEW_KEY).toBe('memento/interactive-session-view-copilot');
  });

  it.each([
    undefined, 'not json', '{}', view(null), view('agent-host-copilotcli:/host-session-1'),
    view({ scheme: 'vscode-chat-session', path: '/local-chat' }), view({ scheme: 'agent-host-copilotcli', path: '/a/b' }),
    view({ scheme: 'agent-host-copilotcli', path: 7 }), view({ scheme: 'agent-host-', path: '/x' }),
  ])('reads nothing from %j', (value) => {
    expect(chatViewOwner(value)).toBeUndefined();
  });
});

describe('windowStateDb', () => {
  it('is beside the extension\'s folder in the window\'s storage', () => {
    expect(windowStateDb(join('data', 'workspaceStorage', 'abc', 'publisher.extension'))).toBe(join('data', 'workspaceStorage', 'abc', 'state.vscdb'));
  });

  it('is nowhere in a window without storage', () => {
    expect(windowStateDb(undefined)).toBeUndefined();
    expect(windowStateDb('')).toBeUndefined();
  });
});

/** A stand-in for a window's `state.vscdb`, with these keys. */
function stateFile(values: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rollcall-window-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.vscdb');
  const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file);
  try {
    db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    const insert = db.prepare('INSERT INTO ItemTable VALUES (?, ?)');
    for (const [key, value] of Object.entries(values)) insert.run(key, value);
  } finally {
    db.close();
  }
  return file;
}

describe('readWindowState', () => {
  it.skipIf(!hasSqlite)('reads the keys asked for and nothing else', () => {
    const file = stateFile({ wanted: 'one', 'also wanted': 'two', other: 'three' });
    expect(Object.fromEntries(readWindowState(file, ['wanted', 'also wanted', 'missing']) ?? [])).toEqual({ wanted: 'one', 'also wanted': 'two' });
  });

  it('says when a file cannot be read, and reads nothing for no keys', () => {
    expect(readWindowState('nowhere.vscdb', ['wanted'], () => { throw new Error('unable to open'); })).toBeUndefined();
    const broken = { rows: () => { throw new Error('database disk image is malformed'); }, close: vi.fn() };
    expect(readWindowState('a.vscdb', ['wanted'], () => broken)).toBeUndefined();
    expect(broken.close).toHaveBeenCalledOnce();
    const open = vi.fn();
    expect(readWindowState('a.vscdb', [], open)?.size).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it('takes text a database hands over as bytes', () => {
    const rows = [{ key: 'wanted', value: new TextEncoder().encode('one') }, { key: 7, value: 'x' }, { key: 'odd', value: 7 }, null];
    expect([...(readWindowState('a.vscdb', ['wanted'], () => ({ rows: () => rows, close: () => undefined })) ?? [])]).toEqual([['wanted', 'one']]);
  });
});

describe('WindowStateWatch', () => {
  /** A watch over a stand-in file whose time and value the test moves; it keeps the value's length only. */
  function watch(file: { path: string | undefined } = { path: 'a.vscdb' }) {
    const state = { stamp: 1 as number | undefined, value: 'one', fail: false };
    const open = vi.fn(() => {
      if (state.fail) throw new Error('database is locked');
      return { rows: () => [{ key: 'k', value: state.value }], close: () => undefined };
    });
    const changed = vi.fn();
    const made = new WindowStateWatch(file.path, ['k'], (values) => values.get('k')?.length, changed, { open, writtenAt: () => state.stamp });
    onTestFinished(() => made.dispose());
    return { state, open, changed, watch: made };
  }

  it('reads the file again only when it was written again, and keeps only what it takes from it', () => {
    const { state, open, changed, watch: w } = watch();
    expect(w.check()).toEqual({ value: 3, writtenAt: 1 });
    state.value = 'three';
    expect(w.check()).toEqual({ value: 3, writtenAt: 1 });
    state.stamp = 2;
    expect(w.check()).toEqual({ value: 5, writtenAt: 2 });
    state.stamp = 3;
    expect(w.check()).toEqual({ value: 5, writtenAt: 3 });
    expect(open).toHaveBeenCalledTimes(3);
    expect(changed.mock.calls).toEqual([[true], [true], [false]]);
    expect(JSON.stringify(w.snapshot())).not.toContain('three');
  });

  it('keeps what it knew when a read fails, and tries again at the next look', () => {
    const { state, changed, watch: w } = watch();
    w.check();
    state.stamp = 2;
    state.value = 'three';
    state.fail = true;
    expect(w.check()).toEqual({ value: 3, writtenAt: 1 });
    state.fail = false;
    expect(w.check()).toEqual({ value: 5, writtenAt: 2 });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('knows nothing without a file, and forgets what it knew when the file goes', () => {
    const none = watch({ path: undefined });
    expect(none.watch.check()).toEqual({});
    expect(none.open).not.toHaveBeenCalled();
    const { state, changed, watch: w } = watch();
    w.check();
    state.stamp = undefined;
    expect(w.check()).toEqual({});
    expect(changed.mock.calls).toEqual([[true], [true]]);
  });

  it('looks every few seconds once started, and no more once disposed', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { state, open, watch: w } = watch();
    w.start();
    w.start();
    expect(open).toHaveBeenCalledTimes(1);
    state.stamp = 2;
    vi.advanceTimersByTime(WINDOW_STATE_POLL_MS);
    expect(open).toHaveBeenCalledTimes(2);
    w.dispose();
    state.stamp = 3;
    vi.advanceTimersByTime(WINDOW_STATE_POLL_MS * 3);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
