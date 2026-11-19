import { describe, expect, it, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import {
  checkCanOpen, OFFICIAL_EXTENSION_ID, OPEN_COMMAND, OPEN_OPTIONS, openableRecords, openRecord, openSession, sessionUri, type OpenRecordEffects,
} from '../../src/tools/claude/openSession';
import { getStrings } from '../../src/view/strings';
import { createTabSeenWatcher } from '../../src/tools/claude/tabSeen';

const SESSION = '0b6f7c1e-3d2a-4f5b-9c8d-1a2b3c4d5e6f';

describe('checkCanOpen', () => {
  it('allows only official-extension sessions of this window', () => {
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'c:\\work\\webshop\\api' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: true });
    expect(checkCanOpen({ entrypoint: 'cli', cwd: 'C:\\work\\webshop' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'notVsCodeSession' });
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\other' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'otherWindow' });
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop' }, ['C:\\work\\webshop'], false, 'win32')).toEqual({ canOpen: false, reason: 'extensionMissing' });
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work/Webshop' }, ['/work/webshop'], true, 'linux')).toEqual({ canOpen: false, reason: 'otherWindow' });
  });

  it('treats a missing entrypoint as not a VS Code session', () => {
    expect(checkCanOpen({ cwd: 'C:\\work\\webshop' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'notVsCodeSession' });
  });

  it('refuses a session whose folder is unknown, or a window without folders', () => {
    expect(checkCanOpen({ entrypoint: 'claude-vscode' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'otherWindow' });
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop' }, [], true, 'win32')).toEqual({ canOpen: false, reason: 'otherWindow' });
  });

  it('goes by the folder a session was started in once it has moved into a git worktree', () => {
    const moved = { entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop-fix-cart', originCwd: 'c:\\work\\webshop' };
    // Started in this window's folder, working in a worktree next to it: still this window's session.
    expect(checkCanOpen(moved, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: true });
    // The window that is open on the worktree folder did not start it.
    expect(checkCanOpen(moved, ['C:\\work\\webshop-fix-cart'], true, 'win32')).toEqual({ canOpen: false, reason: 'otherWindow' });
    expect(openableRecords([moved], ['C:\\work\\webshop'], true, 'win32')).toEqual([moved]);
  });

  it('compares whole path segments, never a name prefix', () => {
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop-admin' }, ['C:\\work\\webshop'], true, 'win32').canOpen).toBe(false);
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work/webshop-admin' }, ['/work/webshop'], true, 'linux').canOpen).toBe(false);
  });

  it('normalises separators, trailing separators and dot segments', () => {
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:/work/webshop/api/' }, ['C:\\work\\webshop\\'], true, 'win32').canOpen).toBe(true);
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work/webshop/api/../api' }, ['/work/webshop/'], true, 'darwin').canOpen).toBe(true);
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work/webshop/../other' }, ['/work/webshop'], true, 'linux').canOpen).toBe(false);
  });

  it('accepts a session in any of the window folders, and in a root folder', () => {
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'D:\\docs\\webshop' }, ['C:\\work\\webshop', 'd:\\docs'], true, 'win32').canOpen).toBe(true);
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work' }, ['C:\\'], true, 'win32').canOpen).toBe(true);
    expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work' }, ['/'], true, 'linux').canOpen).toBe(true);
  });

  it('names the official extension', () => {
    expect(OFFICIAL_EXTENSION_ID).toBe('anthropic.claude-code');
  });
});

describe('openSession', () => {
  it('opens through the official command, where the user keeps Claude Code, with no prompt', async () => {
    const exec = vi.fn(() => Promise.resolve(undefined));
    const openUri = vi.fn(() => Promise.resolve(true));

    await openSession(SESSION, exec, openUri);

    expect(OPEN_COMMAND).toBe('claude-vscode.editor.open');
    expect(exec).toHaveBeenCalledTimes(1);
    // Session id, then no prompt, no column, no group, not the full editor, and the option that makes the
    // official extension open the session in the side bar when that is where the user keeps it. Without
    // the option it opens a new editor tab for a session that is not running and rewrites the user's setting.
    expect(exec).toHaveBeenCalledWith(
      'claude-vscode.editor.open', SESSION, undefined, undefined, undefined, undefined, { programmatic: 'honor-preferred-location' },
    );
    expect(openUri).not.toHaveBeenCalled();
  });

  it('falls back to the URI when the command fails, and never does both when it succeeds', async () => {
    const failing = vi.fn(() => Promise.reject(new Error("command 'claude-vscode.editor.open' not found")));
    const openUri = vi.fn(() => Promise.resolve(true));

    await openSession(SESSION, failing, openUri);

    expect(failing).toHaveBeenCalledTimes(1);
    expect(openUri).toHaveBeenCalledTimes(1);
    expect(openUri).toHaveBeenCalledWith(`vscode://anthropic.claude-code/open?session=${SESSION}`);

    const working = vi.fn(() => Promise.resolve(undefined));
    const unused = vi.fn(() => Promise.resolve(true));
    await openSession(SESSION, working, unused);
    expect(unused).not.toHaveBeenCalled();
  });

  it('falls back when the command throws before returning a promise', async () => {
    const throwing = vi.fn((): Promise<unknown> => { throw new Error('boom'); });
    const openUri = vi.fn(() => Promise.resolve(true));

    await openSession(SESSION, throwing, openUri);

    expect(openUri).toHaveBeenCalledTimes(1);
  });

  it('uses the scheme of the running product for the fallback', async () => {
    const openUri = vi.fn(() => Promise.resolve(true));

    await openSession(SESSION, () => Promise.reject(new Error('missing')), openUri, 'vscode-insiders');

    expect(openUri).toHaveBeenCalledWith(`vscode-insiders://anthropic.claude-code/open?session=${SESSION}`);
  });

  it('does nothing at all for a session id that is not a plain id', async () => {
    for (const bad of ['', '../x', 'a/b', 'a\\b', 'a\u0000b', 'a&prompt=hi', 'a b', 'x'.repeat(200)]) {
      const exec = vi.fn(() => Promise.resolve(undefined));
      const openUri = vi.fn(() => Promise.resolve(true));

      await openSession(bad, exec, openUri);

      expect(exec, bad).not.toHaveBeenCalled();
      expect(openUri, bad).not.toHaveBeenCalled();
    }
  });

  it('builds the fallback URI with the id encoded and nothing else', () => {
    expect(sessionUri(SESSION)).toBe(`vscode://anthropic.claude-code/open?session=${SESSION}`);
    expect(sessionUri(SESSION, 'vscode-insiders')).toBe(`vscode-insiders://anthropic.claude-code/open?session=${SESSION}`);
  });
});

const record = (fields: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `claude-code:${SESSION}`, source: 'claude-code', sessionId: SESSION, state: 'yourTurn', endsWithQuestion: false,
  title: 'Fix the cart total', activeSubagents: 0, entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop', ...fields,
});

/** Every effect `openRecord` takes, as spies; `exec` and `openUri` succeed unless replaced. */
function effects(overrides: Partial<OpenRecordEffects> = {}): OpenRecordEffects & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    markSeen: vi.fn((id: string) => { calls.push(`markSeen:${id}`); }),
    check: vi.fn(() => ({ canOpen: true }) as const),
    exec: vi.fn(() => { calls.push('exec'); return Promise.resolve(undefined); }),
    openUri: vi.fn(() => { calls.push('openUri'); return Promise.resolve(true); }),
    scheme: 'vscode',
    location: {
      preferred: vi.fn(() => 'panel' as const),
      hasSessionTab: vi.fn(() => false),
      tabChosen: vi.fn(() => false),
      ask: vi.fn(() => { calls.push('ask'); return Promise.resolve(undefined); }),
      preferSidebar: vi.fn(() => { calls.push('preferSidebar'); return Promise.resolve(); }),
      rememberTab: vi.fn(() => { calls.push('rememberTab'); }),
    },
    strings: getStrings('en'),
    inform: vi.fn((message: string) => { calls.push(`inform:${message}`); }),
    warn: vi.fn((message: string) => { calls.push(`warn:${message}`); }),
    ...overrides,
  };
}

describe('openRecord', () => {
  it('marks the session seen, then opens it through the official command', async () => {
    const fx = effects();

    await openRecord(record(), fx);

    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'exec']);
    expect(fx.exec).toHaveBeenCalledWith(OPEN_COMMAND, SESSION, undefined, undefined, undefined, undefined, OPEN_OPTIONS);
  });

  it('marks the session seen even when it cannot be opened here, says why, and never runs the command', async () => {
    const fx = effects({ check: vi.fn(() => ({ canOpen: false, reason: 'otherWindow' }) as const) });

    await openRecord(record(), fx);

    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, `inform:${getStrings('en')['open.otherWindow']}`]);
    expect(fx.exec).not.toHaveBeenCalled();
    expect(fx.openUri).not.toHaveBeenCalled();
    expect(fx.warn).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<OpenRecordEffects>]>([
    ['the fallback URI returns false', { exec: () => Promise.reject(new Error('missing')), openUri: () => Promise.resolve(false) }],
    ['the fallback URI fails', { exec: () => Promise.reject(new Error('missing')), openUri: () => Promise.reject(new Error('no handler')) }],
  ])('reports a failed jump once, naming the session, when %s', async (_name, overrides) => {
    const fx = effects(overrides);

    await openRecord(record(), fx);

    expect(fx.warn).toHaveBeenCalledTimes(1);
    expect(fx.warn).toHaveBeenCalledWith('Could not open the session "Fix the cart total".');
    expect(fx.inform).not.toHaveBeenCalled();
  });

  it('says whether it handed the session to the official extension', async () => {
    await expect(openRecord(record(), effects())).resolves.toBe(true);
    await expect(openRecord(record(), effects({ exec: () => Promise.reject(new Error('missing')) }))).resolves.toBe(true);
    await expect(openRecord(record(), effects({ check: vi.fn(() => ({ canOpen: false, reason: 'otherWindow' }) as const) }))).resolves.toBe(false);
    const failing = effects({ exec: () => Promise.reject(new Error('missing')), openUri: () => Promise.resolve(false) });
    await expect(openRecord(record(), failing)).resolves.toBe(false);
  });

  it('reports nothing when the command succeeds or the fallback opens', async () => {
    const viaCommand = effects();
    const viaUri = effects({ exec: () => Promise.reject(new Error('missing')) });

    await openRecord(record(), viaCommand);
    await openRecord(record(), viaUri);

    expect(viaCommand.warn).not.toHaveBeenCalled();
    expect(viaUri.warn).not.toHaveBeenCalled();
  });

  it('names the session in Turkish and on one line, with a link pattern defused', async () => {
    const fx = effects({
      exec: () => Promise.reject(new Error('missing')), openUri: () => Promise.resolve(false), strings: getStrings('tr'),
    });

    await openRecord(record({ title: 'Fix\n the [cart](command:x)\u0007 total' }), fx);

    expect(fx.warn).toHaveBeenCalledWith('"Fix the [cart] (command:x) total" oturumu açılamadı.');
  });
});

describe('openableRecords', () => {
  const here = record({ id: 'claude-code:a', title: 'webshop docs', cwd: 'C:\\work\\webshop' });
  const elsewhere = record({ id: 'claude-code:b', title: 'webshop docs', cwd: 'C:\\work\\admin' });
  const tab = { label: 'webshop docs', viewType: 'claudeVSCodePanel', group: 1 };

  const watch = (records: SessionRecord[]): { markSeen: ReturnType<typeof vi.fn>; activate(): void } => {
    let active: typeof tab | undefined;
    const markSeen = vi.fn();
    const w = createTabSeenWatcher({
      activeTab: () => active,
      describe: (t: typeof tab) => t,
      records: () => openableRecords(records, ['C:\\work\\webshop'], true, 'win32'),
      markSeen,
    });
    return { markSeen, activate: () => { active = tab; w.check(); } };
  };

  it('keeps only the records this window can open', () => {
    expect(openableRecords([here, elsewhere, record({ id: 'claude-code:c', entrypoint: 'cli' })], ['C:\\work\\webshop'], true, 'win32'))
      .toEqual([here]);
    expect(openableRecords([here], ['C:\\work\\webshop'], false, 'win32')).toEqual([]);
  });

  it('lets a same-titled session in another folder neither block the tab mark nor receive it', () => {
    const both = watch([here, elsewhere]);
    const onlyElsewhere = watch([elsewhere]);

    both.activate();
    onlyElsewhere.activate();

    expect(both.markSeen).toHaveBeenCalledTimes(1);
    expect(both.markSeen).toHaveBeenCalledWith('claude-code:a');
    expect(onlyElsewhere.markSeen).not.toHaveBeenCalled();
  });
});

describe('openSession result', () => {
  it('says whether the session was opened', async () => {
    const ok = (): Promise<unknown> => Promise.resolve(undefined);
    const missing = (): Promise<unknown> => Promise.reject(new Error('missing'));

    expect(await openSession(SESSION, ok, () => Promise.resolve(false))).toBe(true);
    expect(await openSession(SESSION, missing, () => Promise.resolve(true))).toBe(true);
    expect(await openSession(SESSION, missing, () => Promise.resolve(false))).toBe(false);
    expect(await openSession(SESSION, missing, () => Promise.reject(new Error('no handler')))).toBe(false);
    expect(await openSession('../x', ok, () => Promise.resolve(true))).toBe(false);
  });
});

describe('a closed session', () => {
  it('can be opened here although its folder is not known yet', () => {
    const closed = { state: 'closed' as const, entrypoint: 'claude-vscode' };

    // It was remembered because this window could open it; its folder is read from the transcript later.
    expect(checkCanOpen(closed, [], true, 'win32')).toEqual({ canOpen: true });
    expect(checkCanOpen(closed, [], false, 'win32')).toEqual({ canOpen: false, reason: 'extensionMissing' });
    expect(checkCanOpen({ ...closed, entrypoint: 'cli' }, [], true, 'win32')).toEqual({ canOpen: false, reason: 'notVsCodeSession' });
    expect(checkCanOpen({ state: 'idle' as const, entrypoint: 'claude-vscode' }, [], true, 'win32'))
      .toEqual({ canOpen: false, reason: 'otherWindow' });
  });
});

describe('where a closed session opens', () => {
  const closed = (): SessionRecord => record({ state: 'closed' });
  const withLocation = (location: Partial<OpenRecordEffects['location']>): ReturnType<typeof effects> => {
    const fx = effects();
    Object.assign(fx.location, location);
    return fx;
  };

  it('asks when Claude Code would open it in an editor tab and the window has none, and opens nothing when the question is closed', async () => {
    const fx = effects();

    await openRecord(closed(), fx);

    expect(fx.location.ask).toHaveBeenCalledWith(getStrings('en')['open.askLocation'], 'Open in Side Bar', 'Open in a Tab');
    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'ask']);
    expect(fx.warn).not.toHaveBeenCalled();
  });

  it('sets the side bar as the preferred location first when the user picks it', async () => {
    const fx = withLocation({ ask: vi.fn(() => Promise.resolve('sidebar' as const)) });

    await openRecord(closed(), fx);

    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'preferSidebar', 'exec']);
  });

  it('opens in a tab and does not ask again when the user picks the tab', async () => {
    const fx = withLocation({ ask: vi.fn(() => Promise.resolve('tab' as const)) });

    await openRecord(closed(), fx);

    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'rememberTab', 'exec']);
    expect(fx.location.preferSidebar).not.toHaveBeenCalled();
  });

  it.each([
    ['the side bar is the preferred location already', { preferred: () => 'sidebar' as const }],
    ['the window has a session tab', { hasSessionTab: () => true }],
    ['the user chose tabs before', { tabChosen: () => true }],
  ])('does not ask when %s', async (_name, location) => {
    const fx = withLocation(location);

    await openRecord(closed(), fx);

    expect(fx.location.ask).not.toHaveBeenCalled();
    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'exec']);
  });

  it('never asks for a session that runs: the official extension shows it where it is', async () => {
    const fx = effects();

    await openRecord(record({ state: 'yourTurn' }), fx);

    expect(fx.location.ask).not.toHaveBeenCalled();
    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'exec']);
  });

  it('opens anyway when the question cannot be asked', async () => {
    const fx = withLocation({ ask: vi.fn(() => Promise.reject(new Error('no window'))) });

    await openRecord(closed(), fx);

    expect(fx.calls).toEqual([`markSeen:claude-code:${SESSION}`, 'exec']);
  });
});
