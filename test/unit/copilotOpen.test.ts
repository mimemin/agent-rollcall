import { describe, expect, it, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CHAT_CLIENT, TERMINAL_CLIENT } from '../../src/sources/copilot/paths';
import { checkCanOpen, describeCheck, openChatSession, openRecord, type ChatPlaces, type OpenEffects } from '../../src/tools/copilot/openSession';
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
  });
});

const LINK = 'agent-host-session://copilotcli/host-session-1';

/** A window whose VS Code knows the session under `LINK`, unless `over` says otherwise. */
function chatPlaces(over: Partial<ChatPlaces> = {}) {
  return {
    hostLink: vi.fn((): string | undefined => LINK),
    openLink: vi.fn((): Promise<unknown> => Promise.resolve()),
    showChatView: vi.fn((): Promise<unknown> => Promise.resolve()),
    pickSession: vi.fn((): Promise<unknown> => Promise.resolve()),
    ...over,
  };
}

describe('openChatSession', () => {
  it('opens the session VS Code itself has for the one on disk, and does nothing else', async () => {
    const places = chatPlaces();
    await openChatSession({ sessionId: 's1' }, places);
    expect(places.hostLink).toHaveBeenCalledWith('s1');
    expect(places.openLink).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(places.showChatView).not.toHaveBeenCalled();
    expect(places.pickSession).not.toHaveBeenCalled();
  });

  it('brings the Chat view and then its session picker when VS Code names no session', async () => {
    const places = chatPlaces({ hostLink: () => undefined });
    await openChatSession({ sessionId: 's1' }, places);
    expect(places.openLink).not.toHaveBeenCalled();
    expect(places.showChatView).toHaveBeenCalledOnce();
    expect(places.pickSession).toHaveBeenCalledOnce();
    expect(vi.mocked(places.showChatView).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(places.pickSession).mock.invocationCallOrder[0] ?? 0);
  });

  it.each([
    ['the link does not open', { openLink: vi.fn((): Promise<unknown> => Promise.reject(new Error('no opener'))) }],
    ['the lookup fails', { hostLink: vi.fn((): string | undefined => { throw new Error('busy'); }) }],
  ])('falls back to the Chat view and its picker when %s', async (_, over) => {
    const places = chatPlaces(over);
    await openChatSession({ sessionId: 's1' }, places);
    expect(places.showChatView).toHaveBeenCalledOnce();
    expect(places.pickSession).toHaveBeenCalledOnce();
  });

  it('leaves the Chat view in front when its session picker does not open', async () => {
    const places = chatPlaces({ hostLink: () => undefined, pickSession: vi.fn(() => Promise.reject(new Error('no picker'))) });
    await expect(openChatSession({ sessionId: 's1' }, places)).resolves.toBeUndefined();
    expect(places.showChatView).toHaveBeenCalledOnce();
  });

  it('lets a Chat view that cannot be shown reach the caller, which warns', async () => {
    const places = chatPlaces({ hostLink: () => undefined, showChatView: vi.fn(() => Promise.reject(new Error('no view'))) });
    await expect(openChatSession({ sessionId: 's1' }, places)).rejects.toThrow('no view');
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
