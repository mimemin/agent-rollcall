// Claude Code as a tool: its sessions read from the Claude home, opened through its official extension,
// marked seen from that extension's tabs, and remembered across a reload of the window.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { SessionRecord } from '../../model/sessionRecord';
import { ClaudeCodeSource } from '../../sources/claude/claudeSource';
import { resolveClaudeHome } from '../../sources/claude/paths';
import type { Disposable } from '../../sources/sessionSource';
import { fill, getStrings, type Strings } from '../../view/strings';
import { clickPending, panelSessions, type Opened } from '../openHere';
import type { OpenCheck, Tool, ToolFactory, ToolHost, ToolStatus } from '../tool';
import { windowStateDb, WindowStateWatch } from '../windowState';
import { ClosedSessions } from '../closedSessions';
import { CLAUDE_INFO } from './info';
import { checkCanOpen, OFFICIAL_EXTENSION_ID, openableRecords, openRecord, type ClaudeOpenCheck } from './openSession';
import { CLAUDE_PANEL_CONTAINERS, CLAUDE_PANEL_KEYS, claudePanelSessions, type PanelSession } from './sidePanel';
import { createTabSeenWatcher, isSessionTab, recordsInFront } from './tabSeen';

/** The workspace storage key of the sessions this window had open (ids and times only). */
const CLOSED_KEY = 'closedSessions';
/** Set once the user answered that closed sessions should open in editor tabs: the question is not asked again. */
const TAB_CHOSEN_KEY = 'openClosedInTab';
/** The official extension's settings section; only `preferredLocation` is read, and written on the user's choice. */
const OFFICIAL_SECTION = 'claudeCode';
/** The setting that names the Claude home; a change starts the tool again. */
const HOME_SETTING = 'claudeHome';

/** This window's local workspace folders, as file system paths. */
const workspaceFolderPaths = (): string[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

const officialInstalled = (): boolean => vscode.extensions.getExtension(OFFICIAL_EXTENSION_ID) !== undefined;

/** What the seen watcher needs to know of a tab. */
const describeTab = (tab: vscode.Tab): { label: string; viewType?: string; group: number } => ({
  label: tab.label,
  viewType: tab.input instanceof vscode.TabInputWebview ? tab.input.viewType : undefined,
  group: tab.group.viewColumn,
});

/** Whether the official extension opens sessions in its side panel. */
const prefersSidebar = (): boolean => vscode.workspace.getConfiguration(OFFICIAL_SECTION).get('preferredLocation') === 'sidebar';

/** The sentence in `strings` that says why a session cannot be opened; only the missing extension's names the product. */
const reasonText = (strings: Strings, reason: Extract<ClaudeOpenCheck, { canOpen: false }>['reason']): string =>
  (reason === 'extensionMissing' ? fill(strings['open.extensionMissing'], CLAUDE_INFO.name) : strings[`open.${reason}`]);

/** `strings` with the reasons that name the product filled in; built once per open. */
const withName = (strings: Strings): Strings => ({ ...strings, 'open.extensionMissing': reasonText(strings, 'extensionMissing') });

class ClaudeTool implements Tool {
  readonly info = CLAUDE_INFO;
  private readonly closedSessions: ClosedSessions;
  private readonly tabWatcher: { check(): void };
  private readonly listeners = new Set<() => void>();
  private readonly subscriptions: Disposable[];
  private home = '';
  private homeFound = true;
  /** Set once the home folder of the current source has been looked for. */
  private homeChecked = false;
  /** Set once the current source has published records, or finished its first read with none. */
  private firstReadDone = false;
  private source: ClaudeCodeSource | undefined;
  private sourceListener: Disposable | undefined;
  /** Set by `dispose()`: from then on nothing is read and nothing fires. */
  private disposed = false;
  /** What VS Code saved of the official extension's side panels: the session each one holds. */
  private readonly windowState: WindowStateWatch<PanelSession[]>;
  /** The session last shown from a card in the side panel, while it still decides. */
  private opened: Opened | undefined;
  /** The ids of the records whose session tab is in front of an editor group; worked out once per change. */
  private front: ReadonlySet<string> | undefined;

  constructor(private readonly host: ToolHost) {
    const workspaceState = host.context.workspaceState;
    this.windowState = new WindowStateWatch(
      windowStateDb(host.context.storageUri?.fsPath),
      CLAUDE_PANEL_KEYS,
      claudePanelSessions,
      (valueChanged) => this.onWindowState(valueChanged),
    );
    // Per window: a reload ends the sessions, and their cards come back as closed ones from this list.
    this.closedSessions = new ClosedSessions({
      storage: {
        get: () => workspaceState.get(CLOSED_KEY),
        set: (sessions) => void Promise.resolve(workspaceState.update(CLOSED_KEY, sessions)).catch(() => undefined),
      },
    });
    // Switching to a session's tab marks it seen. Only a change of the active tab counts; nothing is focused or revealed.
    this.tabWatcher = createTabSeenWatcher<vscode.Tab>({
      activeTab: () => vscode.window.tabGroups.activeTabGroup.activeTab,
      describe: describeTab,
      // Only sessions this window can open have a tab here; another folder's session must not block or take the mark.
      records: () => openableRecords(this.getRecords(), workspaceFolderPaths(), officialInstalled(), process.platform),
      markSeen: (id) => host.markSeen(id),
    });
    this.subscriptions = [
      // A session dismissed, started again or grown too old: read again so its closed card goes now.
      this.closedSessions.onDidChange(() => void this.source?.refresh()),
      // The tab in front also says which session this window has open.
      vscode.window.tabGroups.onDidChangeTabs(() => this.onTabs()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.onTabs()),
      // Whether a record can be opened depends on the window's folders and on the official extension.
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.fire()),
      vscode.extensions.onDidChange(() => this.fire()),
    ];
  }

  start(): void {
    if (this.disposed) return;
    this.windowState.start();
    this.sourceListener?.dispose();
    this.source?.dispose();
    // A setting that is not text (a hand-edited settings file) counts as not set.
    const setting = this.host.setting<unknown>(HOME_SETTING);
    this.home = resolveClaudeHome(typeof setting === 'string' ? setting : undefined, process.env, homedir());
    const next = new ClaudeCodeSource({
      home: this.home,
      seenAt: (id) => this.host.seenAt(id),
      dismissedAt: (id) => this.host.dismissedAt(id),
      waitsAsideAt: (id) => this.host.waitsAsideAt(id),
      cacheFile: join(this.host.storage, 'token-cache.json'),
      closed: () => this.closedSessions.closed(),
    });
    this.source = next;
    this.homeChecked = false;
    this.firstReadDone = false;
    this.sourceListener = next.onDidChange(() => this.onRecords());
    // With no session at all nothing is published: the end of the first read settles the empty state.
    const firstRead = (): void => {
      if (this.source !== next) return;
      this.firstReadDone = true;
      this.fire();
    };
    void next.start().then(firstRead, firstRead);
    void this.checkHome();
    this.fire();
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    await Promise.all([this.source?.refresh(), this.checkHome()]);
  }

  /** Looks for the Claude home again and fires when the answer changed. */
  async checkHome(): Promise<void> {
    if (this.disposed) return;
    const checked = this.home;
    const found = await stat(checked).then((s) => s.isDirectory(), () => false);
    if (checked !== this.home || (this.homeChecked && found === this.homeFound)) return;
    this.homeChecked = true;
    this.homeFound = found;
    this.fire();
  }

  getRecords(): SessionRecord[] {
    return this.source?.getRecords() ?? [];
  }

  /** No sessions shown as "none" before the first read: only a missing home settles it sooner. */
  status(): ToolStatus {
    const format = this.source?.formatNotes();
    return { homeFound: this.homeFound, loaded: this.homeChecked && (this.firstReadDone || !this.homeFound), ...(format === undefined ? {} : { format }) };
  }

  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck {
    const check = this.check(record);
    return check.canOpen ? check : { canOpen: false, reason: reasonText(strings, check.reason) };
  }

  /**
   * Whether this window has the session open now: its session tab in front of an editor group, or the session a
   * side panel of the official extension holds. True only when that is known, since a wrong mark is worse than
   * none. Never throws.
   */
  isOpenHere(record: SessionRecord): boolean {
    if (!this.check(record).canOpen) return false;
    if (this.frontIds().has(record.id)) return true;
    const state = this.windowState.snapshot();
    // A panel that another container hides holds its session out of view.
    const shown = (state.value ?? []).filter((panel) => this.host.panels?.shown([panel.container]) !== false);
    return panelSessions(shown.map((panel) => panel.sessionId), state.writtenAt, this.opened).includes(record.sessionId);
  }

  /** Marks the session seen, then opens it when this window can, or says why it cannot. Never starts a process. */
  async open(record: SessionRecord): Promise<void> {
    const shown = await this.openNow(record);
    // Shown in the side panel, the session is there before VS Code saves the panel's state again. A session that has
    // a tab is shown in its tab, which the tab rule sees.
    // Without a title no tab can be told apart, and the click is not taken.
    if (shown && prefersSidebar() && record.title !== undefined && !this.hasSessionTabTitled(record.title)) {
      this.opened = { sessionId: record.sessionId, at: Date.now() };
      // Which of the two panels it went to is not known.
      this.host.panels?.noteShown(Object.values(CLAUDE_PANEL_CONTAINERS));
    }
    this.fire();
  }

  private hasSessionTabTitled(title: string | undefined): boolean {
    return title !== undefined && vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => {
      const facts = describeTab(tab);
      return isSessionTab(facts.viewType) && facts.label === title;
    }));
  }

  private openNow(record: SessionRecord): Promise<boolean> {
    return openRecord(record, {
      markSeen: (id) => this.host.markSeen(id),
      check: (r) => this.check(r),
      exec: (command, ...args) => vscode.commands.executeCommand(command, ...args),
      openUri: (uri) => vscode.env.openExternal(vscode.Uri.parse(uri, true)),
      scheme: vscode.env.uriScheme,
      strings: withName(getStrings(vscode.env.language)),
      location: {
        preferred: () => (prefersSidebar() ? 'sidebar' : 'panel'),
        hasSessionTab: () => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => isSessionTab(describeTab(tab).viewType))),
        tabChosen: () => this.host.context.globalState.get(TAB_CHOSEN_KEY) === true,
        ask: (message, sidebar, tab) => vscode.window.showInformationMessage(message, sidebar, tab)
          .then((picked) => (picked === sidebar ? 'sidebar' : picked === tab ? 'tab' : undefined)),
        preferSidebar: () => vscode.workspace.getConfiguration(OFFICIAL_SECTION)
          .update('preferredLocation', 'sidebar', vscode.ConfigurationTarget.Global),
        rememberTab: () => void this.host.context.globalState.update(TAB_CHOSEN_KEY, true),
      },
      inform: (message) => void vscode.window.showInformationMessage(message),
      // The message names the session; nothing of it goes into a log.
      warn: (message) => void vscode.window.showWarningMessage(message),
    });
  }

  /** A closed session is forgotten: its card is gone for good. Any other record is the caller's. */
  dismiss(record: SessionRecord): boolean {
    if (record.state !== 'closed') return false;
    this.closedSessions.dismiss(record.sessionId);
    return true;
  }

  affectedBy(affects: (key: string) => boolean): boolean {
    return affects(HOME_SETTING);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sourceListener?.dispose();
    this.source?.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.windowState.dispose();
    this.closedSessions.dispose();
    this.listeners.clear();
  }

  /** A tab event redraws only when the sessions in front changed: most tab events are of files. */
  private onTabs(): void {
    this.tabWatcher.check();
    const before = this.front === undefined ? undefined : [...this.front].join('\n');
    this.front = undefined;
    if ([...this.frontIds()].join('\n') !== before) this.fire();
  }

  private frontIds(): ReadonlySet<string> {
    if (this.front === undefined) {
      const tabs = vscode.window.tabGroups.all.flatMap((group) => (group.activeTab === undefined ? [] : [describeTab(group.activeTab)]));
      const openable = openableRecords(this.getRecords(), workspaceFolderPaths(), officialInstalled(), process.platform);
      this.front = new Set(recordsInFront(tabs, openable));
    }
    return this.front;
  }

  /** A new save of the window redraws when what it says changed, or when it ends a click. */
  private onWindowState(valueChanged: boolean): void {
    const hadClick = this.opened !== undefined;
    if (!clickPending(this.windowState.snapshot().writtenAt, this.opened)) this.opened = undefined;
    if (valueChanged || hadClick) this.fire();
  }

  private check(record: SessionRecord): ClaudeOpenCheck {
    return checkCanOpen(record, workspaceFolderPaths(), officialInstalled(), process.platform);
  }

  private onRecords(): void {
    // The first records are drawn as they arrive (cards still loading say so), not after the whole first pass.
    this.firstReadDone = true;
    const running = this.getRecords().filter((r) => r.state !== 'closed');
    // Only sessions this window could open again are remembered for the next run.
    this.closedSessions.observe(
      openableRecords(running, workspaceFolderPaths(), officialInstalled(), process.platform),
      running.map((r) => r.sessionId),
    );
    this.fire();
    void this.checkHome();
  }

  private fire(): void {
    if (this.disposed) return;
    this.front = undefined;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One listener's fault never stops the others.
      }
    }
  }
}

export const CLAUDE_FACTORY: ToolFactory = {
  info: CLAUDE_INFO,
  settingsKey: 'claudeCode',
  create: (host) => new ClaudeTool(host),
};
