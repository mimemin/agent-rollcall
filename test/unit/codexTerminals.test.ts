import { describe, expect, it, vi } from 'vitest';
import { getStrings } from '../../src/view/strings';
import { atFolderRoot, checkCanOpen, describeCheck, OPEN_SIDEBAR_COMMAND, openRecord, sidebarSession } from '../../src/tools/codex/openSession';
import { isCodexCommand, TerminalMatcher } from '../../src/tools/codex/terminals';
import type { SessionRecord } from '../../src/model/sessionRecord';

const CWD = '/Users/dev/webshop';

describe('isCodexCommand', () => {
  it.each([
    'codex', 'codex resume', '  codex --model gpt-6-luna', '/opt/bin/codex', 'C:\\tools\\codex.exe', 'codex.cmd',
    'npx @openai/codex', 'npx -y @openai/codex@0.169.0', 'pnpm dlx @openai/codex', 'CODEX_HOME=/tmp/c codex',
  ])('takes %s for the terminal UI', (line) => expect(isCodexCommand(line)).toBe(true));

  it.each(['codex exec "fix it"', 'codex e x', 'git status', 'codexify', 'echo codex', 'npx prettier', ''])(
    'does not take %s', (line) => expect(isCodexCommand(line)).toBe(false));
});

describe('TerminalMatcher', () => {
  it('matches the one codex run in the session folder', () => {
    const m = new TerminalMatcher<string>('darwin');
    m.started('t1', 'codex', CWD, 1_000);
    m.started('t2', 'npm test', CWD, 1_000);
    m.started('t3', 'codex', '/Users/dev/other', 1_000);
    expect(m.find(CWD, 2_000)).toBe('t1');
    expect(m.find(`${CWD}/`, 60_000)).toBe('t1'); // a later thread of the same run (/new)
  });

  it('does not match a run started after the session', () => {
    const m = new TerminalMatcher<string>('darwin');
    m.started('t1', 'codex', CWD, 100_000);
    expect(m.find(CWD, 1_000)).toBeUndefined();
  });

  it('tells two runs in one folder apart only by a start close to the session', () => {
    const m = new TerminalMatcher<string>('darwin');
    m.started('t1', 'codex', CWD, 1_000);
    m.started('t2', 'codex', CWD, 60_000);
    expect(m.find(CWD, 60_500)).toBe('t2');
    expect(m.find(CWD, 1_500)).toBe('t1');
    expect(m.find(CWD, 200_000)).toBeUndefined(); // either could have started it
  });

  it('forgets a run that ended or whose terminal closed', () => {
    const m = new TerminalMatcher<string>('darwin');
    m.started('t1', 'codex', CWD, 1_000);
    m.ended('t1');
    expect(m.find(CWD, 2_000)).toBeUndefined();
  });

  it('ignores case on Windows only', () => {
    const win = new TerminalMatcher<string>('win32');
    win.started('t1', 'codex', 'C:\\Work\\Webshop', 1_000);
    expect(win.find('c:\\work\\webshop', 2_000)).toBe('t1');
    const mac = new TerminalMatcher<string>('darwin');
    mac.started('t1', 'codex', '/Work/Webshop', 1_000);
    expect(mac.find('/work/webshop', 2_000)).toBeUndefined();
  });

  it('needs a folder and a start time', () => {
    const m = new TerminalMatcher<string>('darwin');
    m.started('t1', 'codex', undefined, 1_000);
    expect(m.find(CWD, 2_000)).toBeUndefined();
    m.started('t1', 'codex', CWD, 1_000);
    expect(m.find(undefined, 2_000)).toBeUndefined();
    expect(m.find(CWD, undefined)).toBeUndefined();
  });
});

const record = (entrypoint: string): SessionRecord => ({
  id: 'codex:t1', source: 'codex', sessionId: 't1', state: 'yourTurn', endsWithQuestion: false,
  activeSubagents: 0, entrypoint, cwd: CWD, title: 'Fix the cart total',
});

describe('Codex checkCanOpen', () => {
  it('opens a terminal session only when its terminal was found', () => {
    expect(checkCanOpen(record('codex-tui'), [], false, 'darwin', true)).toEqual({ canOpen: true });
    expect(checkCanOpen(record('codex-tui'), [CWD], true, 'darwin', false)).toEqual({ canOpen: false, reason: 'terminalNotMatched' });
  });

  it('opens an extension session of this window while the extension is installed', () => {
    expect(checkCanOpen(record('codex_vscode'), [CWD], true, 'darwin')).toEqual({ canOpen: true });
    expect(checkCanOpen(record('codex_vscode'), [CWD], false, 'darwin')).toEqual({ canOpen: false, reason: 'extensionMissing' });
    expect(checkCanOpen(record('codex_vscode'), ['/Users/dev/other'], true, 'darwin')).toEqual({ canOpen: false, reason: 'otherWindow' });
    expect(checkCanOpen(record('codex_app'), [CWD], true, 'darwin')).toEqual({ canOpen: false, reason: 'notVsCodeSession' });
  });

  it('says the action opens the Codex side bar, for an extension session only', () => {
    const en = getStrings('en');
    expect(describeCheck({ canOpen: true }, en, 'Codex', record('codex_vscode'))).toEqual({ canOpen: true, label: 'Open Codex' });
    expect(describeCheck({ canOpen: true }, getStrings('tr'), 'Codex', record('codex_vscode')))
      .toEqual({ canOpen: true, label: 'Codex yan panelini aç' });
    expect(describeCheck({ canOpen: true }, en, 'Codex', record('codex-tui'))).toEqual({ canOpen: true });
  });

  it('takes the one side panel session this window can open for the one the panel holds', () => {
    const side = { id: 'codex:a', entrypoint: 'codex_vscode' };
    const terminal = { id: 'codex:t', entrypoint: 'codex-tui' };
    const other = { id: 'codex:b', entrypoint: 'codex_vscode' };
    const here = (r: { id: string }): boolean => r.id !== 'codex:b';
    expect(sidebarSession([terminal, side, other], here)).toBe('codex:a');
    expect(sidebarSession([side, other], () => true)).toBeUndefined();
    expect(sidebarSession([terminal], () => true)).toBeUndefined();
    expect(sidebarSession([], () => true)).toBeUndefined();
  });

  it('takes a session for the side panel\'s only at the root of one of this window\'s folders', () => {
    const at = (cwd: string | undefined) => ({ cwd });
    expect(atFolderRoot(at(CWD), [CWD], 'darwin')).toBe(true);
    expect(atFolderRoot(at(`${CWD}/`), [CWD], 'darwin')).toBe(true);
    // Another window, opened on a folder below this one's, has its sessions there.
    expect(atFolderRoot(at(`${CWD}/packages/cart`), [CWD], 'darwin')).toBe(false);
    expect(atFolderRoot(at(undefined), [CWD], 'darwin')).toBe(false);
    expect(atFolderRoot(at(''), [CWD], 'darwin')).toBe(false);
    expect(atFolderRoot(at(CWD), [''], 'darwin')).toBe(false);
  });

  it('names Codex in the missing-extension reason', () => {
    expect(describeCheck({ canOpen: false, reason: 'extensionMissing' }, getStrings('en'), 'Codex'))
      .toEqual({ canOpen: false, reason: 'The Codex extension is not installed in this window.' });
  });
});

describe('Codex openRecord', () => {
  const effects = (canOpen: boolean, terminal = true) => ({
    markSeen: vi.fn(), check: () => (canOpen ? { canOpen: true as const } : { canOpen: false as const, reason: 'why' }),
    exec: vi.fn(() => Promise.resolve()), showTerminal: vi.fn(() => terminal), inform: vi.fn(), warn: vi.fn(),
    failedText: (title: string) => `failed ${title}`,
  });

  it('marks seen and shows the terminal of a terminal session', async () => {
    const e = effects(true);
    await openRecord(record('codex-tui'), e);
    expect(e.markSeen).toHaveBeenCalledWith('codex:t1');
    expect(e.showTerminal).toHaveBeenCalled();
    expect(e.exec).not.toHaveBeenCalled();
  });

  it('opens the side bar for an extension session', async () => {
    const e = effects(true);
    await openRecord(record('codex_vscode'), e);
    expect(e.exec).toHaveBeenCalledWith(OPEN_SIDEBAR_COMMAND);
  });

  it('marks seen and explains when it cannot open', async () => {
    const e = effects(false);
    await openRecord(record('codex-tui'), e);
    expect(e.markSeen).toHaveBeenCalled();
    expect(e.inform).toHaveBeenCalledWith('why');
    expect(e.showTerminal).not.toHaveBeenCalled();
  });

  it('warns when the terminal went away in the meantime', async () => {
    const e = effects(true, false);
    await openRecord(record('codex-tui'), e);
    expect(e.warn).toHaveBeenCalledWith('failed Fix the cart total');
  });
});
