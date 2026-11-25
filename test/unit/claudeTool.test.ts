// Claude Code as a tool, against a stand-in `vscode` module and a synthetic Claude home; never the real one.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { ClaudeCodeSource } from '../../src/sources/claude/claudeSource';
import { CLAUDE_FACTORY } from '../../src/tools/claude/claudeTool';
import type { Tool } from '../../src/tools/tool';
import { getStrings } from '../../src/view/strings';
import { assistantText, makeClaudeHome, userPrompt } from '../helpers/claudeHome';
import { hasSqlite, makeWindowState } from '../helpers/agentHostDb';
import type { PanelView } from '../../src/tools/sidePanels';
import { mock, resetMock, switchTab, vscode } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;
const SESSION = '00000000-0000-4000-8000-000000000001';
/** A session of a second home. */
const OTHER_SESSION = '00000000-0000-4000-8000-000000000002';
/** No process has this pid, so the session's registry entry counts as left over. */
const NO_SUCH_PID = 2_147_483_600;
/** The fake sessions' working folder, built without a literal separator. */
const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
/** Generous for a slow CI runner; `waitFor` returns as soon as the condition holds. */
const WAIT = { timeout: 5000 };

/** A record as the tool would publish it; only what the open check and dismiss read matters. */
const record = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `claude-code:${SESSION}`,
  source: 'claude-code',
  sessionId: SESSION,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  entrypoint: 'claude-vscode',
  cwd: WEBSHOP,
  ...over,
});

/**
 * The Claude tool on a fake home holding one session (none with `name: null`), not started yet.
 * With `folders` given, the window has them open and the official extension installed. Everything is
 * disposed when the test ends.
 */
async function created(
  name: string | null = 'webshop-01',
  options: { pid?: number; remembered?: unknown; folders?: string[]; home?: string; windowStorage?: string; panels?: PanelView } = {},
): Promise<{ tool: Tool; workspace: Map<string, unknown>; marked: string[]; home: string }> {
  const made = await makeClaudeHome(name === null ? [] : [{
    pid: options.pid ?? process.pid, sessionId: SESSION, name, status: 'idle',
    transcript: [userPrompt('Fix the cart total.', at(1)), assistantText('m1', 'The cart total is fixed.', at(2))],
  }]);
  onTestFinished(made.cleanup);
  const storage = await mkdtemp(join(tmpdir(), 'rollcall-storage-'));
  onTestFinished(() => rm(storage, { recursive: true, force: true }));
  resetMock({ 'agentRollcall.claudeHome': options.home ?? made.home });
  mock.folders = options.folders ?? [];
  mock.officialInstalled = options.folders !== undefined;

  const workspace = new Map<string, unknown>(options.remembered === undefined ? [] : [['closedSessions', options.remembered]]);
  const context = {
    ...(options.windowStorage === undefined ? {} : { storageUri: { fsPath: options.windowStorage } }),
    workspaceState: {
      get: (key: string): unknown => workspace.get(key),
      update: (key: string, value: unknown): Promise<void> => { workspace.set(key, value); return Promise.resolve(); },
    },
  };
  const marked: string[] = [];
  const tool = CLAUDE_FACTORY.create({
    context: context as never,
    storage,
    seenAt: () => undefined,
    dismissedAt: () => undefined,
    waitsAsideAt: () => undefined,
    markSeen: (id) => marked.push(id),
    setting: <T>(key: string) => mock.settings[`agentRollcall.${key}`] as T | undefined,
    ...(options.panels === undefined ? {} : { panels: options.panels }),
  });
  onTestFinished(() => tool.dispose());
  return { tool, workspace, marked, home: made.home };
}

describe('the Claude Code tool', () => {
  it('reads the sessions of the Claude home and reports them loaded', async () => {
    const { tool } = await created();
    expect(tool.status()).toEqual({ homeFound: true, loaded: false });

    tool.start();

    await vi.waitFor(() => {
      expect(tool.getRecords().map((r) => r.id)).toEqual([`claude-code:${SESSION}`]);
      expect(tool.status()).toEqual({ homeFound: true, loaded: true });
    }, WAIT);
  });

  it('reports no home when the folder does not exist, and is loaded then', async () => {
    const { tool } = await created(null, { home: join(tmpdir(), 'rollcall-no-such-home', 'claude') });

    tool.start();

    await vi.waitFor(() => expect(tool.status()).toEqual({ homeFound: false, loaded: true }), WAIT);
    expect(tool.getRecords()).toEqual([]);
  });

  it('starts again from another folder when the claudeHome setting changed', async () => {
    const { tool } = await created();
    const other = await makeClaudeHome([{
      pid: process.pid, sessionId: OTHER_SESSION, name: 'webshop-02', status: 'idle',
      transcript: [userPrompt('Add a coupon field.', at(3))],
    }]);
    onTestFinished(other.cleanup);
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords().map((r) => r.sessionId)).toEqual([SESSION]), WAIT);

    mock.settings['agentRollcall.claudeHome'] = other.home;
    expect(tool.affectedBy((key) => key === 'claudeHome')).toBe(true);
    expect(tool.affectedBy((key) => key === 'viewMode')).toBe(false);
    tool.start();

    await vi.waitFor(() => expect(tool.getRecords().map((r) => r.sessionId)).toEqual([OTHER_SESSION]), WAIT);
  });

  it('reads nothing and fires nothing once it is disposed', async () => {
    const { tool } = await created();
    const read = vi.spyOn(ClaudeCodeSource.prototype, 'start');
    onTestFinished(() => { read.mockRestore(); });
    tool.dispose();
    const fired = vi.fn();
    tool.onDidChange(fired);

    tool.start();
    await tool.refresh();
    await tool.checkHome();

    expect(read).not.toHaveBeenCalled();
    expect(fired).not.toHaveBeenCalled();
    expect(tool.getRecords()).toEqual([]);
  });

  it('does not throw from start when the home setting is not text, and reads the home it falls back to', async () => {
    const { tool, home } = await created();
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    mock.settings['agentRollcall.claudeHome'] = 42;

    expect(() => tool.start()).not.toThrow();

    await vi.waitFor(() => expect(tool.getRecords().map((r) => r.id)).toEqual([`claude-code:${SESSION}`]), WAIT);
  });

  it('says in the user\'s language why a terminal session cannot be opened', async () => {
    const { tool } = await created(null, { folders: [WEBSHOP] });
    const cliRecord = record({ entrypoint: 'cli' });

    expect(tool.checkCanOpen(cliRecord, getStrings('en'))).toEqual({ canOpen: false, reason: getStrings('en')['open.notVsCodeSession'] });
    expect(tool.checkCanOpen(cliRecord, getStrings('tr'))).toEqual({ canOpen: false, reason: getStrings('tr')['open.notVsCodeSession'] });
    expect(tool.checkCanOpen(record(), getStrings('en'))).toEqual({ canOpen: true });
  });

  it('names the product when its extension is missing', async () => {
    const { tool } = await created(null);
    mock.folders = [WEBSHOP];

    expect(tool.checkCanOpen(record(), getStrings('en')))
      .toEqual({ canOpen: false, reason: 'The Claude Code extension is not installed in this window.' });
    expect(tool.checkCanOpen(record(), getStrings('tr')))
      .toEqual({ canOpen: false, reason: 'Claude Code eklentisi bu pencerede kurulu değil.' });
  });

  it('shows a session remembered under the workspace key closedSessions as a closed card', async () => {
    const { tool } = await created('webshop-01', {
      pid: NO_SUCH_PID, remembered: [{ sessionId: SESSION, lastLiveAt: Date.now() - 60_000 }],
    });

    tool.start();

    await vi.waitFor(() => expect(tool.getRecords()).toMatchObject([{ sessionId: SESSION, state: 'closed' }]), WAIT);
  });

  it('forgets a closed session on dismiss and leaves any other record to the caller', async () => {
    const { tool, workspace } = await created('webshop-01', {
      pid: NO_SUCH_PID, remembered: [{ sessionId: SESSION, lastLiveAt: Date.now() - 60_000 }],
    });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [closedRecord] = tool.getRecords();
    const workingRecord = record({ id: 'claude-code:other', sessionId: 'other', state: 'working' });

    expect(tool.dismiss(closedRecord as SessionRecord)).toBe(true);
    expect(tool.dismiss(workingRecord)).toBe(false);

    expect(workspace.get('closedSessions')).toEqual([]);
    await vi.waitFor(() => expect(tool.getRecords()).toEqual([]), WAIT);
  });

  it('marks a session seen when its tab becomes the active one', async () => {
    const { tool, marked } = await created('webshop-01', { folders: [WEBSHOP] });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();

    switchTab({ label: running?.title, input: new vscode.TabInputWebview('claudeVSCodePanel'), group: { viewColumn: 1 } });

    expect(marked).toEqual([`claude-code:${SESSION}`]);
  });

  it('knows the session whose tab is in front as the one this window has open', async () => {
    const { tool } = await created('webshop-01', { folders: [WEBSHOP] });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');
    let fired = 0;
    tool.onDidChange(() => { fired++; });

    expect(tool.isOpenHere(running)).toBe(false);
    switchTab({ label: running.title, input: new vscode.TabInputWebview('claudeVSCodePanel'), group: { viewColumn: 1 } });
    expect(tool.isOpenHere(running)).toBe(true);
    expect(fired).toBeGreaterThan(0);
    switchTab({ label: 'notes.md', input: {}, group: { viewColumn: 1 } });
    expect(tool.isOpenHere(running)).toBe(false);
  });

  it('does not take a session of another window\'s folder for one open here', async () => {
    const { tool } = await created('webshop-01', { folders: [join(WEBSHOP, 'elsewhere')] });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');
    switchTab({ label: running.title, input: new vscode.TabInputWebview('claudeVSCodePanel'), group: { viewColumn: 1 } });
    expect(tool.isOpenHere(running)).toBe(false);
  });

  const sidePanel = (sessionID: string): Record<string, string> => ({
    'memento/webviewView.claudeVSCodeSidebarSecondary': JSON.stringify({ webviewState: JSON.stringify({ isFullEditor: false, sessionID }) }),
  });

  it.skipIf(!hasSqlite)('knows the session a side panel of the official extension holds as the one this window has open', async () => {
    const { tool } = await created('webshop-01', { folders: [WEBSHOP], windowStorage: makeWindowState(sidePanel(SESSION)).workspaceStorage });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');

    expect(tool.isOpenHere(running)).toBe(true);
    expect(tool.isOpenHere({ ...running, id: `claude-code:${OTHER_SESSION}`, sessionId: OTHER_SESSION })).toBe(false);
  });

  it.skipIf(!hasSqlite)('takes the session shown from a card in the side panel for the open one until VS Code saves the panel again', async () => {
    const state = makeWindowState(sidePanel(OTHER_SESSION), 30);
    const { tool } = await created('webshop-01', { folders: [WEBSHOP], windowStorage: state.workspaceStorage });
    mock.settings['claudeCode.preferredLocation'] = 'sidebar';
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');
    expect(tool.isOpenHere(running)).toBe(false);

    await tool.open(running);

    expect(tool.isOpenHere(running)).toBe(true);
  });

  it.skipIf(!hasSqlite)('does not take the session of a side panel that another container hides, and takes it when that is not known', async () => {
    let shown: boolean | undefined = false;
    const panels = { shown: vi.fn(() => shown), noteShown: vi.fn() };
    const { tool } = await created('webshop-01', { folders: [WEBSHOP], windowStorage: makeWindowState(sidePanel(SESSION)).workspaceStorage, panels });
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');

    expect(tool.isOpenHere(running)).toBe(false);
    expect(panels.shown).toHaveBeenCalledWith(['workbench.view.extension.claude-sidebar-secondary']);
    shown = undefined;
    expect(tool.isOpenHere(running)).toBe(true);
  });

  it.skipIf(!hasSqlite)('tells the panels of the window that a card showed a session in a Claude Code panel', async () => {
    const panels = { shown: vi.fn(() => undefined), noteShown: vi.fn() };
    const { tool } = await created('webshop-01', { folders: [WEBSHOP], windowStorage: makeWindowState(sidePanel(OTHER_SESSION), 30).workspaceStorage, panels });
    mock.settings['claudeCode.preferredLocation'] = 'sidebar';
    tool.start();
    await vi.waitFor(() => expect(tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = tool.getRecords();
    if (running === undefined) throw new Error('no record');

    await tool.open(running);

    expect(panels.noteShown).toHaveBeenCalledWith(['workbench.view.extension.claude-sidebar', 'workbench.view.extension.claude-sidebar-secondary']);
  });

  /** The tool on a window saved 30 s ago with another session in the side panel, and its one running record. */
  async function clicked(location: string) {
    const state = makeWindowState(sidePanel(OTHER_SESSION), 30);
    const made = await created('webshop-01', { folders: [WEBSHOP], windowStorage: state.workspaceStorage });
    mock.settings['claudeCode.preferredLocation'] = location;
    made.tool.start();
    await vi.waitFor(() => expect(made.tool.getRecords()).toHaveLength(1), WAIT);
    const [running] = made.tool.getRecords();
    if (running === undefined) throw new Error('no record');
    return { tool: made.tool, running };
  }

  it.skipIf(!hasSqlite)('does not take a click for the open session when sessions open in tabs', async () => {
    const { tool, running } = await clicked('panel');
    await tool.open(running);
    expect(tool.isOpenHere(running)).toBe(false);
  });

  it.skipIf(!hasSqlite)('does not take a click for the open session when the session has a tab, which shows it instead', async () => {
    const { tool, running } = await clicked('sidebar');
    const tab = { label: running.title, input: new vscode.TabInputWebview('claudeVSCodePanel'), group: { viewColumn: 1 } };
    switchTab(tab);
    await tool.open(running);
    switchTab({ label: 'notes.md', input: {}, group: { viewColumn: 1 } });
    mock.tabs = [tab];
    expect(tool.isOpenHere(running)).toBe(false);
  });

  it.skipIf(!hasSqlite)('does not take a click for the open session when the session could not be shown', async () => {
    const { tool, running } = await clicked('sidebar');
    mock.onExecute = () => { throw new Error('not registered'); };
    mock.externalResult = false;
    await tool.open(running);
    expect(tool.isOpenHere(running)).toBe(false);
  });
});
