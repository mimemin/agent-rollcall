// Marks a session seen when the user switches to its tab. Pure; no VS Code import: the extension
// passes in how to read the active tab and how to mark a record seen.
//
// Only a *change* of the active tab marks (spec §5.12): a turn that finishes while its tab is already
// in front stays "Your turn" until the user acts. Nothing here focuses or reveals anything.
import type { SessionRecord } from '../../model/sessionRecord';

/** The `viewType` of an official-extension session tab (docs/design/claude-code-internals.md). */
export const SESSION_TAB_VIEW_TYPE = 'claudeVSCodePanel';
/** The workbench may report an extension webview's type with this internal prefix. */
const WEBVIEW_PREFIX = 'mainThreadWebview-';

export const isSessionTab = (viewType: string | undefined): boolean =>
  viewType === SESSION_TAB_VIEW_TYPE || viewType === `${WEBVIEW_PREFIX}${SESSION_TAB_VIEW_TYPE}`;

/**
 * The id of the record a tab shows: only for an official-extension session tab, and only when exactly
 * one record has the tab's label as its title (exact comparison). Otherwise undefined.
 */
export function matchTabToRecord(
  tab: { label: string; viewType?: string },
  records: Pick<SessionRecord, 'id' | 'title'>[],
): string | undefined {
  if (!isSessionTab(tab.viewType) || tab.label === '') return undefined;
  const matches = records.filter((record) => record.title === tab.label);
  return matches.length === 1 ? matches[0]?.id : undefined;
}

/** The ids of the records whose session tab is among `tabs`: the tabs in front of the editor groups. */
export function recordsInFront(
  tabs: readonly { label: string; viewType?: string }[],
  records: Pick<SessionRecord, 'id' | 'title'>[],
): string[] {
  return tabs.flatMap((tab) => matchTabToRecord(tab, records) ?? []);
}

/** What the watcher needs to know of a tab. `group` tells the same title in two editor groups apart. */
export interface TabFacts { label: string; viewType?: string; group: number }

export interface TabSeenDeps<T> {
  /** The active tab of the active editor group, if any. */
  activeTab(): T | undefined;
  describe(tab: T): TabFacts;
  records(): Pick<SessionRecord, 'id' | 'title'>[];
  markSeen(id: string): void;
}

/**
 * Watches for the active tab to change. Call `check` on every tab and tab-group event; it marks the
 * session of the newly active tab seen. The tab active when the watcher is created never marks, and
 * the same tab reported again (the same object, or one with the same group, type and label) is no change.
 */
export function createTabSeenWatcher<T>(deps: TabSeenDeps<T>): { check(): void } {
  const key = (tab: T | undefined): string | undefined => {
    if (tab === undefined) return undefined;
    const facts = deps.describe(tab);
    return JSON.stringify([facts.group, facts.viewType ?? '', facts.label]);
  };
  let last = deps.activeTab();
  let lastKey = key(last);
  return {
    check(): void {
      const tab = deps.activeTab();
      if (tab === last) {
        lastKey = key(tab); // the same tab, perhaps renamed: not a change
        return;
      }
      const tabKey = key(tab);
      const changed = tabKey !== lastKey;
      last = tab;
      lastKey = tabKey;
      if (!changed || tab === undefined) return;
      const id = matchTabToRecord(deps.describe(tab), deps.records());
      if (id !== undefined) deps.markSeen(id);
    },
  };
}
