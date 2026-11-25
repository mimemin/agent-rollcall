// GitHub Copilot as a tool, against a stand-in `vscode` module: where a click on a Chat view session leads.
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CHAT_CLIENT } from '../../src/sources/copilot/paths';
import { COPILOT_FACTORY } from '../../src/tools/copilot/copilotTool';
import { CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND } from '../../src/tools/copilot/openSession';
import type { Tool } from '../../src/tools/tool';
import { getStrings } from '../../src/view/strings';
import { chatOf, hasSqlite, makeAgentHostDb, makeWindowState } from '../helpers/agentHostDb';
import type { PanelView } from '../../src/tools/sidePanels';
import { CWD, finishedTurn, SESSION, sessionStart, shutdown, toJsonl, toolStart, turnStart, userMessage } from '../helpers/copilotLines';
import { movedToNow, workspaceStateOf } from '../helpers/recentLines';
import { mock, resetMock, vscode } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
const ON_DISK = 'disk-session-1';
const record: SessionRecord = {
  id: `copilot:${ON_DISK}`, source: 'copilot', sessionId: ON_DISK, state: 'waitingForYou', endsWithQuestion: false, activeSubagents: 0,
  title: 'Fix the cart', cwd: WEBSHOP, entrypoint: CHAT_CLIENT,
};

/** The tool, with the extension's storage folder at `storage`: VS Code's agent-host database is looked for beside it. */
function tool(
  storage = '', settings: Record<string, unknown> = {}, workspaceStorage?: string, panels?: PanelView, workspace = new Map<string, unknown>(),
): Tool {
  const workspaceState = workspaceStateOf(workspace);
  const created = COPILOT_FACTORY.create({
    context: (workspaceStorage === undefined ? { workspaceState } : { storageUri: { fsPath: workspaceStorage }, workspaceState }) as never,
    storage,
    seenAt: () => undefined,
    dismissedAt: () => undefined,
    waitsAsideAt: () => undefined,
    markSeen: () => undefined,
    setting: <T>(key: string) => settings[key] as T | undefined,
    ...(panels === undefined ? {} : { panels }),
  });
  onTestFinished(() => created.dispose());
  return created;
}

const commands = (): string[] => mock.executed.map((run) => run.command);
const chatTabTitled = (label: string | undefined): { input: unknown; label: string | undefined } => ({ input: new vscode.TabInputChat(), label });

describe('opening a Chat view session of Copilot', () => {
  beforeEach(() => {
    resetMock();
    mock.folders = [WEBSHOP];
    mock.officialInstalled = true;
  });

  it.skipIf(!hasSqlite)('opens the agent-host session VS Code has for it, by the link VS Code\'s own opener takes', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    const copilot = tool(storage);
    await copilot.open(record);
    await copilot.open(record);
    expect(commands()).toEqual(['vscode.open', 'vscode.open']);
    // One argument only: with options VS Code opens an editor and never asks its openers.
    const args = mock.executed[0]?.args ?? [];
    expect(args).toHaveLength(1);
    expect((args[0] as { fsPath: string }).fsPath).toBe('agent-host-session://copilotcli/host-session-1');
    // Never the session's id on disk: under that address VS Code starts a second copy of the session.
    expect(JSON.stringify(mock.executed)).not.toContain(ON_DISK);
  });

  it('brings the Chat view and its session picker when VS Code has no record of the session', async () => {
    await tool().open(record);
    expect(commands()).toEqual([CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND]);
    expect(CHAT_VIEW_FOCUS_COMMAND).toBe('workbench.panel.chat.view.copilot.focus');
    // The picker in the Chat view's title: its pick opens the session the way the Chat view's own list does.
    expect(PICK_SESSION_COMMAND).toBe('workbench.action.chat.pickAgentSession');
  });

  it('can open a Chat view session of this window', () => {
    expect(tool().checkCanOpen(record, getStrings('en'))).toEqual({ canOpen: true });
  });

  it.skipIf(!hasSqlite)('lists an ended Chat view session while VS Code\'s record shows it as unread', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rollcall-copilot-'));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const folder = join(home, 'session-state', ON_DISK);
    mkdirSync(folder, { recursive: true });
    // The tool reads the real clock: the lines are a minute old, a second apart.
    const recent = (lines: object[]): object[] => lines.map((line, i) => ({ ...line, timestamp: new Date(Date.now() - 60_000 + i * 1000).toISOString() }));
    writeFileSync(join(folder, 'events.jsonl'), toJsonl(recent([...finishedTurn(), shutdown(15)])));
    writeFileSync(join(folder, 'workspace.yaml'), `id: ${ON_DISK}\ncwd: ${WEBSHOP}\nclient_name: ${CHAT_CLIENT}\nname: Fix the cart\n`);
    const unread = makeAgentHostDb([chatOf(ON_DISK, 'host-session-1', { unread: true })]);
    const read = makeAgentHostDb([chatOf(ON_DISK)]);

    const listing = tool(unread.storage, { copilotHome: home });
    await listing.start();
    await listing.refresh();
    const silent = tool(read.storage, { copilotHome: home });
    await silent.start();
    await silent.refresh();

    expect(listing.getRecords().map((r) => r.sessionId)).toEqual([ON_DISK]);
    expect(silent.getRecords()).toEqual([]);
  });

  /** An empty Copilot home, so that starting the tool reads no real session. */
  const emptyHome = (): { copilotHome: string } => {
    const home = mkdtempSync(join(tmpdir(), 'rollcall-copilot-'));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    return { copilotHome: home };
  };
  const chatView = (hostId: string): Record<string, string> => ({
    'memento/interactive-session-view-copilot': JSON.stringify({ sessionResource: { scheme: 'agent-host-copilotcli', path: `/${hostId}` }, inputText: 'unsent' }),
  });
  const other: SessionRecord = { ...record, id: 'copilot:disk-session-2', sessionId: 'disk-session-2' };

  it.skipIf(!hasSqlite)('knows the session VS Code\'s Chat view shows as the one this window has open', () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK), chatOf('disk-session-2', 'host-session-2')]);
    const copilot = tool(storage, emptyHome(), makeWindowState(chatView('host-session-1')).workspaceStorage);
    expect(copilot.isOpenHere(record)).toBe(false);
    copilot.start();

    expect(copilot.isOpenHere(record)).toBe(true);
    expect(copilot.isOpenHere(other)).toBe(false);
    mock.folders = [['C:', 'work', 'elsewhere'].join(String.fromCharCode(92))];
    expect(copilot.isOpenHere(record)).toBe(false);
  });

  it.skipIf(!hasSqlite)('does not take the Chat view session while another container hides the Chat view', () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    let shown: boolean | undefined = false;
    const panels = { shown: vi.fn(() => shown), noteShown: vi.fn() };
    const copilot = tool(storage, emptyHome(), makeWindowState(chatView('host-session-1')).workspaceStorage, panels);
    copilot.start();

    expect(copilot.isOpenHere(record)).toBe(false);
    expect(panels.shown).toHaveBeenCalledWith(['workbench.panel.chat']);
    shown = undefined;
    expect(copilot.isOpenHere(record)).toBe(true);
  });

  it.skipIf(!hasSqlite)('tells the panels of the window that a card showed a session in the Chat view', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    const panels = { shown: vi.fn(() => undefined), noteShown: vi.fn() };
    const copilot = tool(storage, emptyHome(), makeWindowState(chatView('host-session-1'), 30).workspaceStorage, panels);
    copilot.start();

    await copilot.open(record);

    expect(panels.noteShown).toHaveBeenCalledWith(['workbench.panel.chat']);
  });

  it.skipIf(!hasSqlite)('takes the session opened from a card for the open one until VS Code saves the Chat view again', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK), chatOf('disk-session-2', 'host-session-2')]);
    const copilot = tool(storage, emptyHome(), makeWindowState(chatView('host-session-2'), 30).workspaceStorage);
    copilot.start();
    expect(copilot.isOpenHere(other)).toBe(true);
    let fired = 0;
    copilot.onDidChange(() => { fired++; });

    await copilot.open(record);

    expect(copilot.isOpenHere(record)).toBe(true);
    expect(copilot.isOpenHere(other)).toBe(false);
    expect(fired).toBeGreaterThan(0);
  });

  it.skipIf(!hasSqlite)('does not take a click for the open session when the link did not open', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    const copilot = tool(storage, emptyHome(), makeWindowState({}, 30).workspaceStorage);
    copilot.start();
    mock.onExecute = (command) => { if (command === 'vscode.open') throw new Error('no opener'); };
    await copilot.open(record);
    expect(commands()).toEqual(['vscode.open', CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND]);
    expect(copilot.isOpenHere(record)).toBe(false);
  });

  it.skipIf(!hasSqlite)('does not take a click for the open session when the session has a chat tab, which shows it instead', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    const copilot = tool(storage, emptyHome(), makeWindowState({}, 30).workspaceStorage);
    copilot.start();
    mock.tabs = [chatTabTitled(record.title)];
    await copilot.open(record);
    expect(copilot.isOpenHere(record)).toBe(false);
  });

  it.skipIf(!hasSqlite)('does not take a click for the open session when it has no title to tell its tab by', async () => {
    const { storage } = makeAgentHostDb([chatOf(ON_DISK)]);
    const copilot = tool(storage, emptyHome(), makeWindowState({}, 30).workspaceStorage);
    copilot.start();
    const untitled: SessionRecord = { ...record, title: undefined };
    await copilot.open(untitled);
    expect(commands()).toEqual(['vscode.open']);
    expect(copilot.isOpenHere(untitled)).toBe(false);
  });

  it('knows of no open session without what VS Code saved of the window', () => {
    const copilot = tool('', emptyHome());
    copilot.start();
    expect(copilot.isOpenHere(record)).toBe(false);
  });
});

describe('a Copilot session the window took down', () => {
  beforeEach(() => {
    resetMock();
    mock.folders = [CWD];
    mock.officialInstalled = true;
  });

  it('comes back as an interrupted card in the next run, until its × forgets it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rollcall-copilot-'));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const folder = join(home, 'session-state', SESSION);
    mkdirSync(folder, { recursive: true });
    const lines = [sessionStart(), userMessage(1, 'Fix it'), turnStart(1), toolStart(2, 'c1')];
    writeFileSync(join(folder, 'events.jsonl'), movedToNow(toJsonl(lines)));
    writeFileSync(join(folder, 'workspace.yaml'), `id: ${SESSION}
cwd: ${CWD}
client_name: ${CHAT_CLIENT}
name: Fix the cart
`);
    const lock = join(folder, `inuse.${process.pid}.lock`);
    writeFileSync(lock, String(process.pid));
    const workspace = new Map<string, unknown>();

    const first = tool('', { copilotHome: home }, undefined, undefined, workspace);
    first.start();
    await vi.waitFor(() => expect(first.getRecords()[0]?.state).toBe('working'));
    await vi.waitFor(() => expect(workspace.get('copilot.closedSessions')).toHaveLength(1));
    first.dispose();
    unlinkSync(lock);

    const second = tool('', { copilotHome: home }, undefined, undefined, workspace);
    second.start();
    await vi.waitFor(() => expect(second.getRecords()[0]).toMatchObject({ state: 'closed', interrupted: true, title: 'Fix the cart' }));
    expect(second.dismiss(second.getRecords()[0] as SessionRecord)).toBe(true);
    await vi.waitFor(() => expect(second.getRecords()).toEqual([]));
    expect(workspace.get('copilot.closedSessions')).toEqual([]);
    expect(second.dismiss(record)).toBe(false);
  });
});
