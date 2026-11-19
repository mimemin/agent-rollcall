import { describe, expect, it, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../src/sources/copilot/paths';
import {
  checkCanOpen, describeCheck, openChatSession, openRecord, sessionLink, type ChatPlaces, type OpenEffects,
} from '../../src/tools/copilot/openSession';
import { isCopilotCommand } from '../../src/tools/copilot/terminals';
import { TerminalMatcher } from '../../src/tools/terminalMatcher';
import { getStrings } from '../../src/view/strings';

const record = (entrypoint: string): SessionRecord => ({
  id: 'copilot:s1', source: 'copilot', sessionId: 's1', state: 'yourTurn', endsWithQuestion: false, activeSubagents: 0,
  title: 'Fix the cart', cwd: '/w/webshop', entrypoint,
});

function effects(over: Partial<OpenEffects> = {}) {
  return {
    markSeen: vi.fn(), check: vi.fn(() => ({ canOpen: true as const })), openChat: vi.fn(() => Promise.resolve()),
    showTerminal: vi.fn(() => true), inform: vi.fn(), warn: vi.fn(), failedText: (title: string) => `failed ${title}`, ...over,
  };
}

describe('isCopilotCommand', () => {
  it.each(['copilot', 'copilot --resume', '/opt/bin/copilot', 'npx -y @github/copilot', 'pnpm dlx @github/copilot@latest', 'FOO=1 copilot', 'copilot.cmd'])(
    'accepts %s', (line) => expect(isCopilotCommand(line)).toBe(true),
  );
  it.each(['copilot --version', 'copilot update', 'copilot help', 'copilot -p "fix it"', 'copilot --prompt=x', 'code .', 'npx vitest', ''])(
    'rejects %s', (line) => expect(isCopilotCommand(line)).toBe(false),
  );
});

describe('the shared terminal matcher', () => {
  it('matches only a run of the tool it was told about', () => {
    const matcher = new TerminalMatcher<string>('darwin', isCopilotCommand);
    matcher.started('t1', 'copilot', '/w/webshop', 100);
    matcher.started('t2', 'npm test', '/w/webshop', 100);
    expect(matcher.find('/w/webshop', 200)).toBe('t1');
    matcher.ended('t1');
    expect(matcher.find('/w/webshop', 200)).toBeUndefined();
  });
});

describe('checkCanOpen', () => {
  it('opens a Chat view session of this window with Copilot installed', () => {
    expect(checkCanOpen(record(CHAT_CLIENT), ['/w/webshop'], true, 'darwin')).toEqual({ canOpen: true });
    expect(checkCanOpen(record(CHAT_CLIENT), ['/w/other'], true, 'darwin')).toEqual({ canOpen: false, reason: 'otherWindow' });
    expect(checkCanOpen(record(CHAT_CLIENT), ['/w/webshop'], false, 'darwin')).toEqual({ canOpen: false, reason: 'extensionMissing' });
  });

  it('opens a terminal session only when its terminal is known', () => {
    expect(checkCanOpen(record(TERMINAL_CLIENT), [], false, 'darwin', true)).toEqual({ canOpen: true });
    expect(checkCanOpen(record(TERMINAL_CLIENT), ['/w/webshop'], true, 'darwin')).toEqual({ canOpen: false, reason: 'terminalNotMatched' });
  });

  it('says the reason in the user\'s language, with the tool\'s name', () => {
    const strings = getStrings('en');
    expect(describeCheck({ canOpen: false, reason: 'extensionMissing' }, strings, 'GitHub Copilot')).toEqual({
      canOpen: false, reason: 'The GitHub Copilot extension is not installed in this window.',
    });
    expect(describeCheck({ canOpen: true }, strings, 'GitHub Copilot')).toEqual({ canOpen: true });
    expect(describeCheck({ canOpen: true }, strings, 'GitHub Copilot', true)).toEqual({ canOpen: true, label: 'Open GitHub Copilot' });
  });
});

/** A window with `tabs` open: opening adds the session's tab unless `sessionTab` is one of them, and moving closes it. */
function chatWindow(tabs: string[], sessionTab: string, over: Partial<ChatPlaces<string>> = {}) {
  const open = [...tabs];
  let active: string | undefined;
  const places = {
    chatTabs: () => open,
    activeChatTab: () => active,
    hasChatTabTitled: (title: string) => open.includes(title),
    showChatView: vi.fn(() => Promise.resolve()),
    pickSession: vi.fn(() => Promise.resolve()),
    linksSessions: () => false,
    openByLink: vi.fn((): Promise<boolean> => Promise.resolve(true)),
    openTab: vi.fn(() => {
      if (!open.includes(sessionTab)) open.push(sessionTab);
      active = sessionTab;
      return Promise.resolve();
    }),
    moveToChatView: vi.fn(() => {
      open.splice(open.indexOf(sessionTab), 1);
      return Promise.resolve();
    }),
    closeTab: vi.fn((tab: string) => {
      open.splice(open.indexOf(tab), 1);
      return Promise.resolve();
    }),
    ...over,
  };
  return { places, open };
}

const finished = { sessionId: 's1', state: 'yourTurn', title: 'mine' } as const;

describe('openChatSession', () => {
  it.each(['waitingForYou', 'working'] as const)('brings the Chat view and its session picker for a session that is %s', async (state) => {
    const { places, open } = chatWindow(['other'], 'mine');
    await openChatSession({ ...finished, state }, places);
    expect(places.showChatView).toHaveBeenCalledOnce();
    expect(places.pickSession).toHaveBeenCalledOnce();
    expect(vi.mocked(places.showChatView).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(places.pickSession).mock.invocationCallOrder[0] ?? 0);
    expect(places.openTab).not.toHaveBeenCalled();
    expect(places.moveToChatView).not.toHaveBeenCalled();
    expect(open).toEqual(['other']);
  });

  it('leaves the Chat view in front when its session picker does not open', async () => {
    const { places } = chatWindow([], 'mine', { pickSession: vi.fn(() => Promise.reject(new Error('no picker'))) });
    await expect(openChatSession({ ...finished, state: 'waitingForYou' }, places)).resolves.toBeUndefined();
    expect(places.showChatView).toHaveBeenCalledOnce();
  });

  it('brings back the tab of a waiting session that has one, and moves nothing', async () => {
    const { places, open } = chatWindow(['mine'], 'mine');
    await openChatSession({ ...finished, state: 'waitingForYou' }, places);
    expect(places.openTab).toHaveBeenCalledWith('s1');
    expect(places.showChatView).not.toHaveBeenCalled();
    expect(places.pickSession).not.toHaveBeenCalled();
    expect(places.moveToChatView).not.toHaveBeenCalled();
    expect(open).toEqual(['mine']);
  });

  it('shows a session that has a chat tab in that tab', async () => {
    const { places, open } = chatWindow(['other', 'mine'], 'mine');
    await openChatSession(finished, places);
    expect(places.openTab).toHaveBeenCalledWith('s1');
    expect(places.moveToChatView).not.toHaveBeenCalled();
    expect(open).toEqual(['other', 'mine']);
  });

  it('brings a session with no chat tab to the Chat view and leaves no tab behind', async () => {
    const { places, open } = chatWindow(['other'], 'mine');
    await openChatSession(finished, places);
    expect(places.moveToChatView).toHaveBeenCalledOnce();
    expect(places.closeTab).not.toHaveBeenCalled();
    expect(open).toEqual(['other']);
  });

  it('closes the extra tab when the Chat view already showed the session and the move left it', async () => {
    const { places, open } = chatWindow([], 'mine', { moveToChatView: vi.fn(() => Promise.resolve()) });
    await openChatSession(finished, places);
    expect(places.closeTab).toHaveBeenCalledWith('mine');
    expect(open).toEqual([]);
  });

  it('keeps the tab when the move fails, since it shows the right session', async () => {
    const { places, open } = chatWindow([], 'mine', { moveToChatView: vi.fn(() => Promise.reject(new Error('gone'))) });
    await expect(openChatSession(finished, places)).resolves.toBeUndefined();
    expect(places.closeTab).not.toHaveBeenCalled();
    expect(open).toEqual(['mine']);
  });

  it('survives a tab that closed by itself just before it was closed here', async () => {
    const { places } = chatWindow([], 'mine', {
      moveToChatView: vi.fn(() => Promise.resolve()), closeTab: vi.fn(() => Promise.reject(new Error('Invalid tab'))),
    });
    await expect(openChatSession(finished, places)).resolves.toBeUndefined();
  });

  it('moves nothing when no chat tab is in front afterwards', async () => {
    const { places } = chatWindow([], 'mine', { activeChatTab: () => undefined });
    await openChatSession(finished, places);
    expect(places.moveToChatView).not.toHaveBeenCalled();
  });

  it('lets a failure to open reach the caller, which warns', async () => {
    const { places } = chatWindow([], 'mine', { openTab: vi.fn(() => Promise.reject(new Error('no'))) });
    await expect(openChatSession(finished, places)).rejects.toThrow('no');
  });
});

describe('sessionLink', () => {
  it('names the window by its folder and the session by its address', () => {
    const windows = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
    expect(sessionLink('vscode', windows, 's-1_a')).toEqual({
      scheme: 'vscode', authority: 'file', path: '/C:/work/webshop', query: 'session=copilotcli:/s-1_a',
    });
    expect(sessionLink('vscode-insiders', '/w/webshop', 's1')).toEqual({
      scheme: 'vscode-insiders', authority: 'file', path: '/w/webshop', query: 'session=copilotcli:/s1',
    });
  });

  it('makes no link for an id that could add to the query', () => {
    expect(sessionLink('vscode', '/w', 's1&windowId=_blank')).toBeUndefined();
    expect(sessionLink('vscode', '/w', '')).toBeUndefined();
  });
});

describe('openChatSession by link', () => {
  const linked = { linksSessions: () => true };

  it.each(['waitingForYou', 'working', 'yourTurn'] as const)('opens a session that is %s by its link and touches nothing else', async (state) => {
    const { places, open } = chatWindow(['other'], 'mine', linked);
    await openChatSession({ ...finished, state }, places);
    expect(places.openByLink).toHaveBeenCalledWith('s1');
    expect(places.openTab).not.toHaveBeenCalled();
    expect(places.showChatView).not.toHaveBeenCalled();
    expect(places.pickSession).not.toHaveBeenCalled();
    expect(open).toEqual(['other']);
  });

  it('still brings back the tab of a session that has one', async () => {
    const { places } = chatWindow(['mine'], 'mine', linked);
    await openChatSession({ ...finished, state: 'waitingForYou' }, places);
    expect(places.openTab).toHaveBeenCalledWith('s1');
    expect(places.openByLink).not.toHaveBeenCalled();
  });

  it.each([
    ['is not taken', (): Promise<boolean> => Promise.resolve(false)],
    ['fails', (): Promise<boolean> => Promise.reject(new Error('no handler'))],
  ])('falls back to the Chat view and its picker when the link %s', async (_, openByLink) => {
    const { places } = chatWindow([], 'mine', { ...linked, openByLink: vi.fn(openByLink) });
    await openChatSession({ ...finished, state: 'waitingForYou' }, places);
    expect(places.showChatView).toHaveBeenCalledOnce();
    expect(places.pickSession).toHaveBeenCalledOnce();
  });

  it('leaves the link alone while the setting is off', async () => {
    const { places } = chatWindow([], 'mine');
    await openChatSession(finished, places);
    expect(places.openByLink).not.toHaveBeenCalled();
    expect(places.openTab).toHaveBeenCalledWith('s1');
  });
});

describe('openRecord', () => {
  it('marks a Chat view session seen and opens its chat', async () => {
    const e = effects();
    await openRecord(record(CHAT_CLIENT), e);
    expect(e.markSeen).toHaveBeenCalledWith('copilot:s1');
    expect(e.openChat).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1' }));
    expect(e.showTerminal).not.toHaveBeenCalled();
  });

  it('shows a terminal session\'s terminal, and warns when it has gone', async () => {
    const shown = effects();
    await openRecord(record(TERMINAL_CLIENT), shown);
    expect(shown.showTerminal).toHaveBeenCalled();
    expect(shown.openChat).not.toHaveBeenCalled();
    const gone = effects({ showTerminal: vi.fn(() => false) });
    await openRecord(record(TERMINAL_CLIENT), gone);
    expect(gone.warn).toHaveBeenCalledWith('failed Fix the cart');
  });

  it('says why it cannot open, and never rejects', async () => {
    const refused = effects({ check: vi.fn(() => ({ canOpen: false as const, reason: 'nope' })) });
    await openRecord(record(CHAT_CLIENT), refused);
    expect(refused.inform).toHaveBeenCalledWith('nope');
    expect(refused.openChat).not.toHaveBeenCalled();
    const failing = effects({ openChat: vi.fn(() => Promise.reject(new Error('x'))), markSeen: vi.fn(() => { throw new Error('y'); }) });
    await expect(openRecord(record(CHAT_CLIENT), failing)).resolves.toBeUndefined();
    expect(failing.warn).toHaveBeenCalledWith('failed Fix the cart');
  });
});
