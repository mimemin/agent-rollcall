// The window tabs as status bar items. The only code that draws them; what they show is `windowTabs.ts`.
import * as vscode from 'vscode';
import type { WindowTab } from './windowTabs';

/** Goes to the window whose registry key is the command's argument. */
export const SWITCH_COMMAND = 'agentRollcall.switchWindow';

/** Left of the status bar, before the items of other extensions, in the tabs' order. */
const FIRST_PRIORITY = 1000;

export class WindowTabsBar {
  private items: vscode.StatusBarItem[] = [];
  private shown = '[]';
  private disposed = false;

  /** Shows `tabs`. The items are made again only when the tabs changed: an item replaced every few seconds would flicker. */
  update(tabs: readonly WindowTab[]): void {
    if (this.disposed) return;
    const next = JSON.stringify(tabs);
    if (next === this.shown) return;
    this.shown = next;
    this.clear();
    tabs.forEach((tab, index) => {
      const item = vscode.window.createStatusBarItem(`agentRollcall.window.${index}`, vscode.StatusBarAlignment.Left, FIRST_PRIORITY - index);
      item.name = 'Agent Rollcall';
      item.text = tab.text;
      item.tooltip = tab.tooltip;
      // This window's own tab goes nowhere.
      if (!tab.current) item.command = { command: SWITCH_COMMAND, title: tab.text, arguments: [tab.key] };
      item.show();
      this.items.push(item);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private clear(): void {
    for (const item of this.items) item.dispose();
    this.items = [];
  }
}
