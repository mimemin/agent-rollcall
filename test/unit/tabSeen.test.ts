import { describe, expect, it, vi } from 'vitest';
import { createTabSeenWatcher, matchTabToRecord, SESSION_TAB_VIEW_TYPE } from '../../src/tools/claude/tabSeen';

const records = [
  { id: 'claude-code:a', title: 'webshop checkout' },
  { id: 'claude-code:b', title: 'webshop search' },
  { id: 'claude-code:c', title: 'webshop docs' },
  { id: 'claude-code:d', title: 'webshop docs' },
  { id: 'claude-code:e' },
];

describe('matchTabToRecord', () => {
  it('matches a session tab by its exact, unique title', () => {
    expect(SESSION_TAB_VIEW_TYPE).toBe('claudeVSCodePanel');
    expect(matchTabToRecord({ label: 'webshop checkout', viewType: 'claudeVSCodePanel' }, records)).toBe('claude-code:a');
    // The workbench may report the webview type with its internal prefix.
    expect(matchTabToRecord({ label: 'webshop search', viewType: 'mainThreadWebview-claudeVSCodePanel' }, records)).toBe('claude-code:b');
  });

  it('does not match when two sessions share the title or the tab is not a session tab', () => {
    expect(matchTabToRecord({ label: 'webshop docs', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop checkout' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop checkout', viewType: 'markdown.preview' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop checkout', viewType: 'claudeVSCodeSidebar' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop checkout', viewType: 'otherclaudeVSCodePanel' }, records)).toBeUndefined();
  });

  it('never matches loosely: case, spacing and a prefix all differ', () => {
    expect(matchTabToRecord({ label: 'Webshop checkout', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop checkout ', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: 'webshop', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
  });

  it('never matches the default tab title or an empty label to a session without a title', () => {
    expect(matchTabToRecord({ label: 'Claude Code', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
    expect(matchTabToRecord({ label: '', viewType: 'claudeVSCodePanel' }, records)).toBeUndefined();
  });
});

type FakeTab = { label: string; viewType?: string; group: number };

const watcher = (initial: FakeTab | undefined) => {
  let active = initial;
  const markSeen = vi.fn();
  const w = createTabSeenWatcher<FakeTab>({
    activeTab: () => active,
    describe: (tab) => ({ label: tab.label, viewType: tab.viewType, group: tab.group }),
    records: () => records,
    markSeen,
  });
  return { markSeen, check: () => w.check(), activate: (tab: FakeTab | undefined) => { active = tab; w.check(); } };
};

describe('createTabSeenWatcher', () => {
  const editor: FakeTab = { label: 'index.ts', group: 1 };
  const checkout: FakeTab = { label: 'webshop checkout', viewType: 'claudeVSCodePanel', group: 1 };

  it('marks a session seen when its tab becomes the active one', () => {
    const t = watcher(editor);

    t.activate(checkout);

    expect(t.markSeen).toHaveBeenCalledTimes(1);
    expect(t.markSeen).toHaveBeenCalledWith('claude-code:a');
  });

  it('does not mark the tab that was already active when it started, nor on events without a change', () => {
    const t = watcher(checkout);

    t.check();
    t.check();

    expect(t.markSeen).not.toHaveBeenCalled();
  });

  it('does not mark again while the same tab stays in front, even when its title changes', () => {
    const t = watcher(editor);
    t.activate(checkout);

    t.check();
    checkout.label = 'webshop search';
    t.check();
    checkout.label = 'webshop checkout';

    expect(t.markSeen).toHaveBeenCalledTimes(1);
  });

  it('treats an equal tab object reported again as the same tab', () => {
    const t = watcher(editor);
    t.activate(checkout);

    t.activate({ ...checkout });

    expect(t.markSeen).toHaveBeenCalledTimes(1);
  });

  it('marks again after switching away and back', () => {
    const t = watcher(editor);

    t.activate(checkout);
    t.activate(editor);
    t.activate(checkout);

    expect(t.markSeen).toHaveBeenCalledTimes(2);
  });

  it('marks when the same title is brought to front in another group', () => {
    const t = watcher(editor);
    t.activate(checkout);

    t.activate({ ...checkout, group: 2 });

    expect(t.markSeen).toHaveBeenCalledTimes(2);
  });

  it('marks nothing for a tab that matches no single session, or when no tab is active', () => {
    const t = watcher(editor);

    t.activate({ label: 'webshop docs', viewType: 'claudeVSCodePanel', group: 1 });
    t.activate(undefined);
    t.activate({ label: 'webshop checkout', group: 1 });

    expect(t.markSeen).not.toHaveBeenCalled();
  });
});
