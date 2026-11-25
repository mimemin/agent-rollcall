// Codex as a tool, against a stand-in `vscode` module: its side bar and the window's side panels.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { CODEX_FACTORY } from '../../src/tools/codex/codexTool';
import type { Tool } from '../../src/tools/tool';
import { mock, resetMock } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
const CONTAINERS = ['workbench.view.extension.codexViewContainer', 'workbench.view.extension.codexSecondaryViewContainer'];
const record: SessionRecord = {
  id: 'codex:0a1b2c3d-0000-4000-8000-000000000002', source: 'codex', sessionId: '0a1b2c3d-0000-4000-8000-000000000002',
  state: 'yourTurn', endsWithQuestion: false, activeSubagents: 0, title: 'Fix the cart', cwd: WEBSHOP, entrypoint: 'codex_vscode',
};

function tool(panels: { shown: () => boolean | undefined; noteShown: (containers: readonly string[]) => void }): Tool {
  const home = mkdtempSync(join(tmpdir(), 'rollcall-codex-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const created = CODEX_FACTORY.create({
    context: {} as never,
    storage: home,
    seenAt: () => undefined,
    dismissedAt: () => undefined,
    waitsAsideAt: () => undefined,
    markSeen: () => undefined,
    setting: <T>(key: string) => (key === 'codexHome' ? home : undefined) as T | undefined,
    panels,
  });
  onTestFinished(() => created.dispose());
  return created;
}

describe('the Codex tool and the window\'s side panels', () => {
  beforeEach(() => {
    resetMock();
    mock.folders = [WEBSHOP];
    mock.officialInstalled = true;
  });

  it('marks no side bar session while another container hides Codex\'s side bar', () => {
    const panels = { shown: vi.fn((): boolean | undefined => false), noteShown: vi.fn() };
    expect(tool(panels).isOpenHere(record)).toBe(false);
    expect(panels.shown).toHaveBeenCalledWith(CONTAINERS);
  });

  it('tells the panels of the window that a card showed a session in Codex\'s side bar, and not for one it cannot open', async () => {
    const panels = { shown: vi.fn((): boolean | undefined => undefined), noteShown: vi.fn() };
    const codex = tool(panels);

    await codex.open(record);
    expect(panels.noteShown).toHaveBeenCalledWith(CONTAINERS);

    panels.noteShown.mockClear();
    mock.folders = [['C:', 'work', 'elsewhere'].join(String.fromCharCode(92))];
    await codex.open(record);
    expect(panels.noteShown).not.toHaveBeenCalled();
  });
});
