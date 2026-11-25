// Which side panel this window shows, from an invented saved layout.
import { describe, expect, it, vi } from 'vitest';
import { CLICK_GRACE_MS } from '../../src/tools/openHere';
import { panelShown, savedParts, SidePanels, type Part } from '../../src/tools/sidePanels';
import { hasSqlite, makeWindowState } from '../helpers/agentHostDb';
import { windowStateDb } from '../../src/tools/windowState';

const CLAUDE = 'workbench.view.extension.claude-sidebar-secondary';
const CHAT = 'workbench.panel.chat';
const CODEX = 'workbench.view.extension.codexViewContainer';
const list = (...ids: string[]): string => JSON.stringify(ids.map((id) => ({ id, visible: true })));

/** A window with Claude Code and the Chat view in the secondary side bar, Codex in the primary one. */
const layout = (over: Record<string, string> = {}): Map<string, string> => new Map(Object.entries({
  'workbench.activity.viewletsWorkspaceState': list('workbench.view.explorer', CODEX),
  'workbench.sideBar.hidden': 'false',
  'workbench.auxiliarybar.viewContainersWorkspaceState': list(CLAUDE, CHAT),
  'workbench.auxiliarybar.activepanelid': CLAUDE,
  'workbench.auxiliaryBar.hidden': 'false',
  'workbench.panel.viewContainersWorkspaceState': list('terminal', 'workbench.panel.output'),
  'workbench.panelpart.activepanelid': 'terminal',
  'workbench.panel.hidden': 'false',
  ...over,
}));

describe('savedParts', () => {
  it('reads each part\'s containers, the one it shows and whether it is hidden', () => {
    expect(savedParts(layout({ 'workbench.panel.hidden': 'true' }))).toEqual([
      { containers: ['workbench.view.explorer', CODEX], active: 'workbench.view.explorer', hidden: false },
      { containers: [CLAUDE, CHAT], active: CLAUDE, hidden: false },
      { containers: ['terminal', 'workbench.panel.output'], active: 'terminal', hidden: true },
    ]);
  });

  it('takes the Explorer for a side bar that names none, and leaves out a part it cannot read', () => {
    const values = layout({ 'workbench.auxiliarybar.viewContainersWorkspaceState': 'not json', 'workbench.sidebar.activeviewletid': CODEX });
    values.delete('workbench.panel.viewContainersWorkspaceState');
    expect(savedParts(values)).toEqual([{ containers: ['workbench.view.explorer', CODEX], active: CODEX, hidden: false }]);
    values.delete('workbench.sidebar.activeviewletid');
    expect(savedParts(values)[0]?.active).toBe('workbench.view.explorer');
  });

  it('takes no id of another shape', () => {
    const values = layout({ 'workbench.auxiliarybar.viewContainersWorkspaceState': JSON.stringify([{ id: 'has space' }, { id: 3 }, null, { id: CHAT }]) });
    expect(savedParts(values)[1]?.containers).toEqual([CHAT]);
  });
});

describe('panelShown', () => {
  const parts = savedParts(layout());

  it('says a container is shown only while its part shows it and is not hidden', () => {
    expect(panelShown(parts, 1000, [CLAUDE])).toBe(true);
    expect(panelShown(parts, 1000, [CHAT])).toBe(false);
    expect(panelShown(parts, 1000, [CODEX])).toBe(false);
    expect(panelShown(savedParts(layout({ 'workbench.auxiliaryBar.hidden': 'true' })), 1000, [CLAUDE])).toBe(false);
  });

  it('is true when any of a tool\'s containers is shown', () => {
    expect(panelShown(parts, 1000, [CODEX, CLAUDE])).toBe(true);
  });

  it('does not know without a saved layout, or for a container in no known part', () => {
    expect(panelShown(undefined, 1000, [CLAUDE])).toBeUndefined();
    expect(panelShown(parts, undefined, [CLAUDE])).toBeUndefined();
    expect(panelShown(parts, 1000, ['workbench.view.extension.elsewhere'])).toBeUndefined();
    const unknownActive: Part[] = [{ containers: [CLAUDE, CHAT], hidden: false }];
    expect(panelShown(unknownActive, 1000, [CHAT])).toBeUndefined();
  });

  it('takes a click on a card as showing its panel and hiding the others of that part, until a save catches up', () => {
    const click = { containers: [CHAT], at: 1000 };
    expect(panelShown(parts, 1000, [CHAT], click)).toBe(true);
    expect(panelShown(parts, 1000, [CLAUDE], click)).toBe(false);
    expect(panelShown(parts, 1000, [CODEX], click)).toBe(false);
    expect(panelShown(savedParts(layout({ 'workbench.auxiliaryBar.hidden': 'true' })), 1000, [CHAT], click)).toBe(true);
    expect(panelShown(parts, 1000 + CLICK_GRACE_MS, [CLAUDE], click)).toBe(true);
  });
});

describe('SidePanels', () => {
  it.skipIf(!hasSqlite)('reads the window\'s layout and ends a click at the first save after it', () => {
    const { workspaceStorage, file } = makeWindowState(Object.fromEntries(layout()), 60);
    const onChange = vi.fn();
    let now = Date.now();
    const panels = new SidePanels(windowStateDb(workspaceStorage), onChange, () => now);
    panels.check();
    expect(file).toContain('state.vscdb');
    expect(panels.shown([CLAUDE])).toBe(true);
    expect(panels.shown([CHAT])).toBe(false);

    panels.noteShown([CHAT]);
    expect(panels.shown([CHAT])).toBe(true);
    expect(panels.shown([CLAUDE])).toBe(false);
    panels.dispose();

    // A save made long after the click, with the layout unchanged: the click is over and the listener hears of it.
    now -= 120_000;
    const later = new SidePanels(windowStateDb(workspaceStorage), onChange, () => now);
    later.noteShown([CHAT]);
    later.check();
    expect(later.shown([CLAUDE])).toBe(true);
    later.dispose();
  });

  it('knows nothing in a window without a state file', () => {
    const panels = new SidePanels(undefined, () => undefined);
    panels.start();
    expect(panels.shown([CLAUDE])).toBeUndefined();
    panels.dispose();
  });
});
