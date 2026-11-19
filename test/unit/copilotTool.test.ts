// GitHub Copilot as a tool, against a stand-in `vscode` module: where a click on a Chat view session leads.
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CHAT_CLIENT } from '../../src/sources/copilot/paths';
import { COPILOT_FACTORY } from '../../src/tools/copilot/copilotTool';
import { CHAT_VIEW_FOCUS_COMMAND, MOVE_TO_CHAT_VIEW_COMMAND, PICK_SESSION_COMMAND } from '../../src/tools/copilot/openSession';
import type { Tool } from '../../src/tools/tool';
import { getStrings } from '../../src/view/strings';
import { mock, resetMock, vscode } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
const record: SessionRecord = {
  id: 'copilot:s1', source: 'copilot', sessionId: 's1', state: 'yourTurn', endsWithQuestion: false, activeSubagents: 0,
  title: 'Fix the cart', cwd: WEBSHOP, entrypoint: CHAT_CLIENT,
};
const chatTab = (label = 'Another chat'): { input: unknown; label: string } => ({ input: new vscode.TabInputChat(), label });

function tool(): Tool {
  const created = COPILOT_FACTORY.create({
    context: {} as never,
    storage: '',
    seenAt: () => undefined,
    dismissedAt: () => undefined,
    waitsAsideAt: () => undefined,
    markSeen: () => undefined,
    setting: () => undefined,
  });
  onTestFinished(() => created.dispose());
  return created;
}

const commands = (): string[] => mock.executed.map((run) => run.command);

describe('opening a Chat view session of Copilot', () => {
  beforeEach(() => {
    resetMock();
    mock.folders = [WEBSHOP];
    mock.officialInstalled = true;
  });

  it('brings a session with no tab to the Chat view, leaving the tabs as they were', async () => {
    const file = { input: {} };
    mock.tabs = [file];
    const opened = chatTab();
    mock.onExecute = (command) => {
      if (command === 'vscode.open') {
        mock.tabs.push(opened);
        mock.activeTab = opened;
      } else if (command === MOVE_TO_CHAT_VIEW_COMMAND) {
        mock.tabs.pop();
      }
    };
    await tool().open(record);
    expect(commands()).toEqual(['vscode.open', 'workbench.action.chat.openInSidebar']);
    const [uri, options] = mock.executed[0]?.args ?? [];
    expect(String(uri)).toBe('copilotcli:/s1');
    // A preview tab would take the place of the file previewed there.
    expect(options).toEqual({ preview: false });
    expect(mock.tabs).toEqual([file]);
    expect(mock.closedTabs).toEqual([]);
  });

  it('stays in the chat tab a session already has', async () => {
    const mine = chatTab();
    mock.tabs = [chatTab(), mine];
    mock.onExecute = (command) => {
      if (command === 'vscode.open') mock.activeTab = mine;
    };
    await tool().open(record);
    expect(commands()).toEqual(['vscode.open']);
  });

  it('closes the tab the move left, when the Chat view already showed the session', async () => {
    const opened = chatTab();
    mock.onExecute = (command) => {
      if (command === 'vscode.open') {
        mock.tabs.push(opened);
        mock.activeTab = opened;
      }
    };
    await tool().open(record);
    expect(mock.closedTabs).toEqual([opened]);
  });

  it('brings the Chat view and its session picker for a session waiting for an answer', async () => {
    await tool().open({ ...record, state: 'waitingForYou' });
    expect(commands()).toEqual([CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND]);
    expect(CHAT_VIEW_FOCUS_COMMAND).toBe('workbench.panel.chat.view.copilot.focus');
    // The picker in the Chat view's title: its pick opens the session the way the Chat view's own list does.
    expect(PICK_SESSION_COMMAND).toBe('workbench.action.chat.pickAgentSession');
  });

  it('brings back the tab of a running session that has one', async () => {
    mock.tabs = [chatTab(record.title)];
    await tool().open({ ...record, state: 'working' });
    expect(commands()).toEqual(['vscode.open']);
  });

  it('names the Chat view on the action when that is all a click will show', () => {
    const strings = getStrings('en');
    expect(tool().checkCanOpen({ ...record, state: 'working' }, strings)).toEqual({ canOpen: true, label: 'Open GitHub Copilot' });
    expect(tool().checkCanOpen(record, strings)).toEqual({ canOpen: true });
  });

  it('takes a tab of another kind in front for no chat tab', async () => {
    mock.onExecute = (command) => {
      if (command === 'vscode.open') mock.activeTab = { input: {} };
    };
    await tool().open(record);
    expect(commands()).toEqual(['vscode.open']);
  });
});
