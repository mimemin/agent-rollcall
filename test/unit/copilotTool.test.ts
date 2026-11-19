// GitHub Copilot as a tool, against a stand-in `vscode` module: where a click on a Chat view session leads.
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CHAT_CLIENT } from '../../src/sources/copilot/paths';
import { COPILOT_FACTORY } from '../../src/tools/copilot/copilotTool';
import { CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND } from '../../src/tools/copilot/openSession';
import type { Tool } from '../../src/tools/tool';
import { getStrings } from '../../src/view/strings';
import { hasSqlite, makeAgentHostDb } from '../helpers/agentHostDb';
import { mock, resetMock } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
const ON_DISK = 'disk-session-1';
const record: SessionRecord = {
  id: `copilot:${ON_DISK}`, source: 'copilot', sessionId: ON_DISK, state: 'waitingForYou', endsWithQuestion: false, activeSubagents: 0,
  title: 'Fix the cart', cwd: WEBSHOP, entrypoint: CHAT_CLIENT,
};

/** The tool, with the extension's storage folder at `storage`: VS Code's agent-host database is looked for beside it. */
function tool(storage = ''): Tool {
  const created = COPILOT_FACTORY.create({
    context: {} as never,
    storage,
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

  it.skipIf(!hasSqlite)('opens the agent-host session VS Code has for it, by the link VS Code\'s own opener takes', async () => {
    const { storage } = makeAgentHostDb([
      { owner: 'copilotcli:/host-session-1', providerData: JSON.stringify({ sdkSessionId: ON_DISK }) },
    ]);
    const copilot = tool(storage);
    await copilot.open(record);
    await copilot.open(record);
    expect(commands()).toEqual(['vscode.open', 'vscode.open']);
    // One argument only: with options VS Code opens an editor and never asks its openers.
    const args = mock.executed[0]?.args ?? [];
    expect(args).toHaveLength(1);
    expect((args[0] as { fsPath: string }).fsPath).toBe('agent-host-session://copilotcli/host-session-1');
  });

  it('brings the Chat view and its session picker when VS Code has no record of the session', async () => {
    await tool().open(record);
    expect(commands()).toEqual([CHAT_VIEW_FOCUS_COMMAND, PICK_SESSION_COMMAND]);
    expect(CHAT_VIEW_FOCUS_COMMAND).toBe('workbench.panel.chat.view.copilot.focus');
    // The picker in the Chat view's title: its pick opens the session the way the Chat view's own list does.
    expect(PICK_SESSION_COMMAND).toBe('workbench.action.chat.pickAgentSession');
  });

  it('never opens the session under its id on disk, which would start a second copy of it', async () => {
    await tool().open({ ...record, state: 'yourTurn' });
    expect(commands()).not.toContain('vscode.open');
    expect(commands()).not.toContain('workbench.action.chat.openInSidebar');
  });

  it('can open a Chat view session of this window', () => {
    expect(tool().checkCanOpen(record, getStrings('en'))).toEqual({ canOpen: true });
  });
});
