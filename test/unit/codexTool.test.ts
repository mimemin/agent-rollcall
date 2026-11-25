// Codex as a tool, against a stand-in `vscode` module: its side bar and the window's side panels.
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { dayFolder } from '../../src/sources/codex/paths';
import { CODEX_FACTORY } from '../../src/tools/codex/codexTool';
import type { Tool } from '../../src/tools/tool';
import { CWD, execCall, meta, taskStarted, THREAD, toJsonl, userText } from '../helpers/codexLines';
import { movedToNow, workspaceStateOf } from '../helpers/recentLines';
import { mock, resetMock } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

const WEBSHOP = ['C:', 'work', 'webshop'].join(String.fromCharCode(92));
const CONTAINERS = ['workbench.view.extension.codexViewContainer', 'workbench.view.extension.codexSecondaryViewContainer'];
const record: SessionRecord = {
  id: 'codex:0a1b2c3d-0000-4000-8000-000000000002', source: 'codex', sessionId: '0a1b2c3d-0000-4000-8000-000000000002',
  state: 'yourTurn', endsWithQuestion: false, activeSubagents: 0, title: 'Fix the cart', cwd: WEBSHOP, entrypoint: 'codex_vscode',
};

function tool(
  panels: { shown: () => boolean | undefined; noteShown: (containers: readonly string[]) => void },
  home = mkdtempSync(join(tmpdir(), 'rollcall-codex-')),
  workspace = new Map<string, unknown>(),
): Tool {
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const created = CODEX_FACTORY.create({
    context: { workspaceState: workspaceStateOf(workspace) } as never,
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

describe('a Codex thread the window took down', () => {
  beforeEach(() => {
    resetMock();
    mock.folders = [CWD];
    mock.officialInstalled = true;
  });

  it('comes back as an interrupted card in the next run, marked open nowhere, until its × forgets it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rollcall-codex-'));
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true });
    const lock = join(home, 'thread-writer-locks', `${THREAD}.lock`);
    writeFileSync(lock, '');
    const folder = dayFolder(home, Date.now());
    mkdirSync(folder, { recursive: true });
    const lines = [meta('codex_vscode'), taskStarted(1), userText(1, 'Run the tests'), execCall(2, 'c1', 'npm test')];
    writeFileSync(join(folder, `rollout-2026-11-17T09-00-00-${THREAD}.jsonl`), movedToNow(toJsonl(lines)));
    const workspace = new Map<string, unknown>();
    const panels = { shown: (): boolean | undefined => undefined, noteShown: vi.fn() };

    const first = tool(panels, home, workspace);
    first.start();
    await vi.waitFor(() => expect(first.getRecords()[0]?.state).toBe('working'));
    await vi.waitFor(() => expect(workspace.get('codex.closedSessions')).toHaveLength(1));
    first.dispose();
    unlinkSync(lock);

    const second = tool(panels, home, workspace);
    second.start();
    await vi.waitFor(() => expect(second.getRecords()[0]).toMatchObject({ state: 'closed', interrupted: true }));
    const closed = second.getRecords()[0] as SessionRecord;
    expect(second.isOpenHere(closed)).toBe(false);
    expect(second.dismiss(closed)).toBe(true);
    await vi.waitFor(() => expect(second.getRecords()).toEqual([]));
    expect(workspace.get('codex.closedSessions')).toEqual([]);
    expect(second.dismiss(record)).toBe(false);
  });
});
