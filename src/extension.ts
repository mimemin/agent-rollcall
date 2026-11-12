import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { isCard, mergeCardOrder, sortRecords } from './model/order';
import type { SessionRecord } from './model/sessionRecord';
import type { SessionSource } from './sources/sessionSource';
import { ClaudeCodeSource } from './sources/claude/claudeSource';
import { resolveClaudeHome } from './sources/claude/paths';
import { ClosedSessions } from './state/closedSessions';
import { UserStateStore } from './state/userState';
import { checkCanOpen, OFFICIAL_EXTENSION_ID, openableRecords, openRecord } from './view/openSession';
import { SessionsViewProvider } from './view/sessionsViewProvider';
import { buildStatus, OPEN_PANEL_COMMAND, toTooltip } from './view/statusBar';
import { getStrings } from './view/strings';
import { createTabSeenWatcher, isSessionTab } from './view/tabSeen';
import { buildViewModel } from './view/viewModel';
import { VIEW_MODES, type ViewMode, type WebviewMessage } from './webview/protocol';

const SECTION = 'agentRollcall';
/** The workspace storage key of the sessions this window had open (ids and times only). */
const CLOSED_KEY = 'closedSessions';
/** Set once the user answered that closed sessions should open in editor tabs: the question is not asked again. */
const TAB_CHOSEN_KEY = 'openClosedInTab';
/** The official extension's settings section; only `preferredLocation` is read, and written on the user's choice. */
const OFFICIAL_SECTION = 'claudeCode';

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration(SECTION);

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

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storage = context.globalStorageUri.fsPath;
  // The state store creates its folder itself; the token cache needs it to exist.
  await mkdir(storage, { recursive: true }).catch(() => undefined);

  const store = new UserStateStore(join(storage, 'state.json'));
  // Per window: a reload ends the sessions, and their cards come back as closed ones from this list.
  const closedSessions = new ClosedSessions({
    storage: {
      get: () => context.workspaceState.get(CLOSED_KEY),
      set: (sessions) => void Promise.resolve(context.workspaceState.update(CLOSED_KEY, sessions)).catch(() => undefined),
    },
  });
  let home = '';
  let homeFound = true;
  /** Set once the home folder of the current source has been looked for. */
  let homeChecked = false;
  /** Set once the current source has published records, or finished its first read with none. */
  let firstReadDone = false;
  let source: SessionSource | undefined;
  let sourceListener: vscode.Disposable | undefined;

  /** Whether the sessions have been read once. No sessions shown as "none" before that: only a missing home settles it sooner. */
  const isLoaded = (): boolean => homeChecked && (firstReadDone || !homeFound);

  const provider = new SessionsViewProvider(context.extensionUri, {
    model: () => buildViewModel({
      records: source?.getRecords() ?? [],
      order: store.order(),
      viewMode: settings().get('viewMode'),
      previewDelayMs: settings().get('previewDelayMs'),
      locale: vscode.env.language,
      now: Date.now(),
      homeFound,
      loaded: isLoaded(),
      workspaceFolders: workspaceFolderPaths(),
      officialInstalled: officialInstalled(),
      platform: process.platform,
    }),
    onMessage: (message) => handleMessage(message),
  });

  // Always visible, also while the view is closed or was never opened: the signal that a session waits.
  const statusItem = vscode.window.createStatusBarItem('agentRollcall.status', vscode.StatusBarAlignment.Right, 100);
  statusItem.name = 'Agent Rollcall';
  statusItem.command = OPEN_PANEL_COMMAND;
  // Set by the item's only disposer, so a late callback (a read or a home check that finishes after
  // deactivation) can never update a disposed item.
  let statusDisposed = false;
  const statusDisposable = { dispose: (): void => { statusDisposed = true; statusItem.dispose(); } };

  /** Copies the current status onto the item. Only sets properties: never opens, reveals or focuses anything. */
  const updateStatus = (): void => {
    if (statusDisposed) return;
    const strings = getStrings(vscode.env.language);
    const status = buildStatus(source?.getRecords() ?? [], strings, store.order(), isLoaded());
    statusItem.text = status.text;
    statusItem.accessibilityInformation = { label: status.aria };
    statusItem.backgroundColor = status.anyWaiting ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    const tooltip = new vscode.MarkdownString('', false);
    tooltip.isTrusted = { enabledCommands: [OPEN_PANEL_COMMAND] };
    tooltip.supportHtml = false;
    toTooltip(status, strings, tooltip);
    statusItem.tooltip = tooltip;
  };
  updateStatus();
  statusItem.show();

  /** Redraws everything that shows the records: the view (with its badge) and the status bar item. */
  const redraw = (): void => {
    provider.update();
    updateStatus();
  };

  /** Looks for the Claude home again and redraws when the answer changed. */
  const checkHome = async (): Promise<void> => {
    const checked = home;
    const found = await stat(checked).then((s) => s.isDirectory(), () => false);
    if (checked !== home || (homeChecked && found === homeFound)) return;
    homeChecked = true;
    homeFound = found;
    redraw();
  };

  const onRecords = (): void => {
    // The first records are drawn as they arrive (cards still loading say so), not after the whole first pass.
    firstReadDone = true;
    const records = source?.getRecords() ?? [];
    const running = records.filter((r) => r.state !== 'closed');
    // Only sessions this window could open again are remembered for the next run.
    closedSessions.observe(
      openableRecords(running, workspaceFolderPaths(), officialInstalled(), process.platform),
      running.map((r) => r.sessionId),
    );
    // An empty read forgets nothing: a registry that cannot be read must not cost the remembered order.
    // Closed cards do not come from the registry, so they are no sign that it was read.
    if (running.length > 0) void store.prune(records.map((r) => r.id), ['claude-code']);
    redraw();
    void checkHome();
  };

  const startSource = (): void => {
    sourceListener?.dispose();
    source?.dispose();
    home = resolveClaudeHome(settings().get<string>('claudeHome'), process.env, homedir());
    const next = new ClaudeCodeSource({
      home,
      seenAt: (id) => store.seenAt(id),
      dismissedAt: (id) => store.dismissedAt(id),
      cacheFile: join(storage, 'token-cache.json'),
      closed: () => closedSessions.closed(),
    });
    source = next;
    homeChecked = false;
    firstReadDone = false;
    sourceListener = next.onDidChange(onRecords);
    // With no session at all nothing is published: the end of the first read settles the empty state.
    const firstRead = (): void => {
      if (source !== next) return;
      firstReadDone = true;
      redraw();
    };
    void next.start().then(firstRead, firstRead);
    void checkHome();
    redraw();
  };

  async function writeViewMode(mode: ViewMode): Promise<void> {
    const inspected = settings().inspect('viewMode');
    const target = inspected?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await settings().update('viewMode', mode, target);
  }

  async function pickViewMode(): Promise<void> {
    const strings = getStrings(vscode.env.language);
    const items = VIEW_MODES.map((mode) => ({ label: strings[`viewMode.${mode}`], mode }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: strings['viewMode.placeholder'] });
    if (picked !== undefined) await writeViewMode(picked.mode);
  }

  /** The live record with this id; an id from the webview is only ever used to look one up. */
  const findRecord = (id: string): SessionRecord | undefined => source?.getRecords().find((r) => r.id === id);

  /** Marks the session seen, then opens it when this window can, or says why it cannot. Never starts a process. */
  function open(record: SessionRecord): void {
    void openRecord(record, {
      markSeen: (id) => void store.markSeen(id, Date.now()),
      check: (r) => checkCanOpen(r, workspaceFolderPaths(), officialInstalled(), process.platform),
      exec: (command, ...args) => vscode.commands.executeCommand(command, ...args),
      openUri: (uri) => vscode.env.openExternal(vscode.Uri.parse(uri, true)),
      scheme: vscode.env.uriScheme,
      strings: getStrings(vscode.env.language),
      location: {
        preferred: () => (vscode.workspace.getConfiguration(OFFICIAL_SECTION).get('preferredLocation') === 'sidebar' ? 'sidebar' : 'panel'),
        hasSessionTab: () => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => isSessionTab(describeTab(tab).viewType))),
        tabChosen: () => context.globalState.get(TAB_CHOSEN_KEY) === true,
        ask: (message, sidebar, tab) => vscode.window.showInformationMessage(message, sidebar, tab)
          .then((picked) => (picked === sidebar ? 'sidebar' : picked === tab ? 'tab' : undefined)),
        preferSidebar: () => vscode.workspace.getConfiguration(OFFICIAL_SECTION)
          .update('preferredLocation', 'sidebar', vscode.ConfigurationTarget.Global),
        rememberTab: () => void context.globalState.update(TAB_CHOSEN_KEY, true),
      },
      inform: (message) => void vscode.window.showInformationMessage(message),
      // The message names the session; nothing of it goes into a log.
      warn: (message) => void vscode.window.showWarningMessage(message),
    });
  }

  /** Stores the new card order: every displayed record keeps its slot, the cards' slots take the new order. */
  function reorder(cardOrder: string[]): void {
    const displayed = sortRecords(source?.getRecords() ?? [], store.order());
    const cards = displayed.filter((r) => isCard(r.state)).map((r) => r.id);
    void store.setOrder(mergeCardOrder(displayed.map((r) => r.id), cards, cardOrder));
  }

  function handleMessage(message: WebviewMessage): void {
    switch (message.type) {
      case 'ready':
        void checkHome();
        return;
      case 'copyName': {
        // One line: a name with line breaks or tabs pasted into a terminal would run as several commands.
        const name = findRecord(message.id)?.peerName?.replace(/\s+/g, ' ').trim();
        if (name !== undefined && name !== '') void vscode.env.clipboard.writeText(name);
        return;
      }
      case 'open': {
        const record = findRecord(message.id);
        if (record !== undefined) open(record);
        return;
      }
      case 'markSeen': {
        const record = findRecord(message.id);
        if (record !== undefined) void store.markSeen(record.id, Date.now());
        return;
      }
      case 'dismiss': {
        const record = findRecord(message.id);
        if (record?.state === 'closed') closedSessions.dismiss(record.sessionId);
        // A question seen and left unanswered: the session joins the idle ones until it asks again.
        else if (record?.state === 'unanswered') void store.markDismissed(record.id, Date.now());
        return;
      }
      case 'reorder':
        reorder(message.ids);
        return;
    }
  }

  // Switching to a session's tab marks it seen. Only a change of the active tab counts; nothing is focused or revealed.
  const tabWatcher = createTabSeenWatcher<vscode.Tab>({
    activeTab: () => vscode.window.tabGroups.activeTabGroup.activeTab,
    describe: describeTab,
    // Only sessions this window can open have a tab here; another folder's session must not block or take the mark.
    records: () => openableRecords(source?.getRecords() ?? [], workspaceFolderPaths(), officialInstalled(), process.platform),
    markSeen: (id) => void store.markSeen(id, Date.now()),
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsViewProvider.viewId, provider),
    provider,
    statusDisposable,
    store,
    closedSessions,
    // A session dismissed, started again or grown too old: read again so its closed card goes now.
    closedSessions.onDidChange(() => void source?.refresh()),
    store.onDidChange(() => {
      redraw();
      // A seen mark decides "Your turn" and a set-aside mark ends an unanswered question: read again now, not at the next poll.
      void source?.refresh();
    }),
    { dispose: () => { sourceListener?.dispose(); source?.dispose(); } },
    vscode.window.tabGroups.onDidChangeTabs(() => tabWatcher.check()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => tabWatcher.check()),
    // Whether a record can be opened depends on the window's folders and on the official extension.
    vscode.workspace.onDidChangeWorkspaceFolders(() => provider.update()),
    vscode.extensions.onDidChange(() => provider.update()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${SECTION}.claudeHome`)) startSource();
      else if (event.affectsConfiguration(`${SECTION}.viewMode`) || event.affectsConfiguration(`${SECTION}.previewDelayMs`)) {
        provider.update();
      }
    }),
    vscode.commands.registerCommand('agentRollcall.focus', () =>
      vscode.commands.executeCommand(`${SessionsViewProvider.viewId}.focus`),
    ),
    vscode.commands.registerCommand('agentRollcall.refresh', async () => {
      await Promise.all([source?.refresh(), checkHome()]);
    }),
    vscode.commands.registerCommand('agentRollcall.setViewMode', pickViewMode),
  );

  // Seen marks first, so the first records already use them (never rejects).
  await store.load();
  startSource();
}

export function deactivate(): void {}
