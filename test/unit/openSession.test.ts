import { describe, expect, it, vi } from 'vitest';
import { checkCanOpen, OFFICIAL_EXTENSION_ID, OPEN_COMMAND, openSession, sessionUri } from '../../src/view/openSession';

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
  it('opens through the official command with only the session id', async () => {
    const exec = vi.fn(() => Promise.resolve(undefined));
    const openUri = vi.fn(() => Promise.resolve(true));

    await openSession(SESSION, exec, openUri);

    expect(OPEN_COMMAND).toBe('claude-vscode.editor.open');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith('claude-vscode.editor.open', SESSION);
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
