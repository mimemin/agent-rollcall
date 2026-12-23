import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { isCard, keepUnshownSources, mergeCardOrder, sortRecords } from './model/order';
import type { SessionRecord } from './model/sessionRecord';
import { UserStateStore } from './state/userState';
import { TOOL_FACTORIES } from './tools';
import type { Disposable } from './sources/sessionSource';
import { SidePanels } from './tools/sidePanels';
import type { Tool, ToolFactory, ToolHost } from './tools/tool';
import { ToolSet } from './tools/toolSet';
import { RepoNames } from './tools/repoName';
import { groupByFolder } from './tools/windowGroups';
import { readSessionsFrom, splitByWindow } from './tools/windowScope';
import { windowStateDb } from './tools/windowState';
import { SessionsViewProvider } from './view/sessionsViewProvider';
import { buildStatus, OPEN_PANEL_COMMAND, toTooltip } from './view/statusBar';
import { getStrings, type Strings } from './view/strings';
import { buildViewModel, needsYouCount, readViewMode } from './view/viewModel';
import { VIEW_MODES, type ViewMode, type WebviewMessage } from './webview/protocol';

const SECTION = 'agentRollcall';

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration(SECTION);

/** The tool's on/off setting, under `agentRollcall`. */
const enabledKey = (factory: ToolFactory): string => `${factory.settingsKey}.enabled`;

/** The folders on disk this window has open. */
const windowFolders = (): string[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

/** A tool is on unless its setting is exactly false. */
const isEnabled = (factory: ToolFactory): boolean => settings().get(enabledKey(factory)) !== false;

/**
 * Makes one call into a tool. A throw gives `fallback` and a rejected promise resolves to undefined,
 * so one tool's fault costs that call only, never the other tools or the caller.
 */
function safely<T>(call: () => T, fallback: T): T {
  try {
    const result = call();
    return result instanceof Promise ? (result.catch(() => undefined) as T) : result;
  } catch {
    return fallback;
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storage = context.globalStorageUri.fsPath;
  // The state store creates its folder itself; the token cache needs it to exist.
  await mkdir(storage, { recursive: true }).catch(() => undefined);

  const store = new UserStateStore(join(storage, 'state.json'));
  // A save of the window that changes which panel is shown changes the "open here" marks of every tool.
  const panels = new SidePanels(windowStateDb(context.storageUri?.fsPath), () => redraw());
  const host: ToolHost = {
    context,
    storage,
    seenAt: (id) => store.seenAt(id),
    dismissedAt: (id) => store.dismissedAt(id),
    waitsAsideAt: (id) => store.waitsAsideAt(id),
    markSeen: (id) => void store.markSeen(id, Date.now()),
    setting: <T>(key: string) => settings().get<T>(key),
    panels,
  };

  // A tool subscribes to VS Code events when it is created, so a tool that is off does not exist.
  const running = new Map<ToolFactory, { tool: Tool; listener: Disposable }>();
  let set = new ToolSet([]);
  /** Set once the seen marks are read: a tool starts only then, so its first records already use them. */
  let marksRead = false;
  /** Set by the tools' only disposer, so a late settings change creates nothing. */
  let toolsDisposed = false;

  /**
   * Creates the tools that are on and missing (and starts them once the seen marks are read), disposes the ones
   * that are off, and rebuilds the set in factory order. A tool that cannot be created is skipped. Returns the
   * tools it created.
   */
  function applyEnabled(): Tool[] {
    if (toolsDisposed) return [];
    const created: Tool[] = [];
    for (const factory of TOOL_FACTORIES) {
      const on = isEnabled(factory);
      if (on && !running.has(factory)) {
        const entry = createTool(factory);
        if (entry === undefined) continue;
        running.set(factory, entry);
        created.push(entry.tool);
      } else if (!on) {
        stopTool(factory);
      }
    }
    rebuildSet();
    if (marksRead) startTools(created);
    return created;
  }

  /** The factory's tool with the listener attached to it; undefined when either call throws. */
  function createTool(factory: ToolFactory): { tool: Tool; listener: Disposable } | undefined {
    const tool = safely(() => factory.create(host), undefined);
    if (tool === undefined) return undefined;
    const listener = safely(() => tool.onDidChange(onToolChange), undefined);
    if (listener === undefined) safely(() => tool.dispose(), undefined);
    return listener === undefined ? undefined : { tool, listener };
  }

  /** The running tools, in factory order. */
  function rebuildSet(): void {
    set = new ToolSet(TOOL_FACTORIES.flatMap((factory) => running.get(factory)?.tool ?? []));
  }

  /** Starts `tools`. One whose start throws is disposed and leaves the set; the others start all the same. */
  function startTools(tools: readonly Tool[]): void {
    const failed = tools.filter((tool) => !safely(() => { tool.start(); return true; }, false));
    if (failed.length === 0) return;
    for (const [factory, { tool }] of running) if (failed.includes(tool)) stopTool(factory);
    rebuildSet();
    redraw();
  }

  /** Disposes the factory's tool, if it runs, with the listener attached to it. */
  function stopTool(factory: ToolFactory): void {
    const current = running.get(factory);
    if (current === undefined) return;
    running.delete(factory);
    safely(() => current.listener.dispose(), undefined);
    safely(() => current.tool.dispose(), undefined);
  }

  const toolsDisposable = {
    dispose: (): void => {
      toolsDisposed = true;
      for (const factory of running.keys()) stopTool(factory);
      set = new ToolSet([]);
    },
  };

  /** Whether the panel lists the other windows' sessions too, at the user's request. Not saved. */
  let showingOthers = false;

  /** The ids seen in this window's folders, and the folders they were seen in (`splitByWindow`). */
  let homed = new Set<string>();
  let homedIn = '';

  /**
   * Every record, and the split into this window's and the others'. Only what is drawn goes by it: the
   * card order, the marks and the tools keep every record.
   */
  const scope = (strings: Strings): { all: SessionRecord[]; mine: SessionRecord[]; others: SessionRecord[] } => {
    const all = set.records();
    if (readSessionsFrom(settings().get('sessionsFrom')) === 'allWindows') return { all, mine: all, others: [] };
    const openable = (record: SessionRecord): boolean => set.checkCanOpen(record, strings).canOpen;
    const folders = windowFolders();
    if (folders.join('\n') !== homedIn) {
      homed = new Set();
      homedIn = folders.join('\n');
    }
    return { all, ...splitByWindow(all, folders, openable, process.platform, homed) };
  };

  /** The repository names of other windows' folders, read when their sessions are first shown. */
  const repoNames = new RepoNames(() => provider.update());

  const provider = new SessionsViewProvider(context.extensionUri, {
    model: () => {
      // Once per model: every record's open check reads the same strings.
      const strings = getStrings(vscode.env.language);
      const { all, mine, others } = scope(strings);
      const shown = showingOthers && others.length > 0;
      return buildViewModel({
        records: shown ? all : mine,
        others: others.length === 0 ? undefined : {
          count: others.length, needsYou: needsYouCount(others), shown,
          ...(shown ? { groups: groupByFolder(others, process.platform, (folder) => repoNames.get(folder)) } : {}),
        },
        order: store.order(),
        viewMode: settings().get('viewMode'),
        previewDelayMs: settings().get('previewDelayMs'),
        locale: vscode.env.language,
        now: Date.now(),
        homeFound: set.homeFound(),
        lookedFor: set.names(),
        // Another window's record is no sign that this window's sessions have been read.
        loaded: shown || mine.length > 0 || set.settled(),
        formatIssues: set.formatIssues(),
        check: (record) => set.checkCanOpen(record, strings),
        here: (record) => set.isOpenHere(record),
      });
    },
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

  // Where a shape a reader did not know is written down, once per tool, version and kind: the name of the kind,
  // never what the file held. The panel says the same in one sentence while it lasts.
  const log = vscode.window.createOutputChannel('Agent Rollcall', { log: true });
  const logged = new Set<string>();
  const logFormatIssues = (): void => {
    for (const issue of set.formatIssues()) {
      const tool = issue.version === undefined ? issue.name : `${issue.name} ${issue.version}`;
      for (const kind of issue.unknown) {
        const key = `${issue.id}\u0000${issue.version ?? ''}\u0000${kind}`;
        if (logged.has(key)) continue;
        logged.add(key);
        log.warn(`${tool}: its files hold a shape this build does not know ("${kind}"); some states may be off. `
          + 'Please report the tool version at https://github.com/mimemin/agent-rollcall/issues.');
      }
    }
  };

  /** Copies the current status onto the item. Only sets properties: never opens, reveals or focuses anything. */
  const updateStatus = (): void => {
    if (statusDisposed) return;
    const strings = getStrings(vscode.env.language);
    const { mine } = scope(strings);
    const status = buildStatus(mine, strings, store.order(), mine.length > 0 || set.settled());
    statusItem.text = status.text;
    statusItem.accessibilityInformation = { label: status.aria };
    statusItem.backgroundColor = status.anyWaiting ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    const tooltip = new vscode.MarkdownString('', false);
    tooltip.isTrusted = { enabledCommands: [OPEN_PANEL_COMMAND] };
    tooltip.supportHtml = false;
    toTooltip(status, strings, tooltip);
    statusItem.tooltip = tooltip;
  };

  /** Redraws everything that shows the records: the view (with its badge) and the status bar item. */
  const redraw = (): void => {
    provider.update();
    updateStatus();
    logFormatIssues();
  };

  // Only now: a tool's change listener may run as soon as it is attached, and it touches all of the above.
  applyEnabled();
  updateStatus();
  statusItem.show();
  panels.start();

  function onToolChange(): void {
    // Only the tools with a session that runs are pruned. An empty read forgets nothing: sessions that cannot
    // be read must not cost the remembered order. Closed cards are no sign that the running sessions were read.
    // A tool that is off is no live source, so the order of its sessions is kept for when it is on again.
    const live = set.liveSources();
    if (live.length > 0) void store.prune(set.records().map((r) => r.id), live);
    redraw();
  }

  async function writeViewMode(mode: ViewMode): Promise<void> {
    const inspected = settings().inspect('viewMode');
    const target = inspected?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await settings().update('viewMode', mode, target);
  }

  /**
   * The button in the view's title bar: a press switches between Auto and Rows. Cards is no stop of its own,
   * since Auto shows cards wherever they fit and the press would change nothing; a view set to Cards (from the
   * list or in the settings) goes to Rows. It goes by the setting; which of the three buttons was pressed says
   * nothing.
   */
  async function toggleViewMode(): Promise<void> {
    await writeViewMode(readViewMode(settings().get('viewMode')) === 'rows' ? 'auto' : 'rows');
  }

  /**
   * Tells VS Code the view mode: the title bar shows the button for that mode (`when` clauses in the manifest),
   * which carries the icon of the mode a press moves to, as VS Code's own view buttons do.
   */
  function publishViewMode(): void {
    void vscode.commands.executeCommand('setContext', `${SECTION}.viewMode`, readViewMode(settings().get('viewMode')));
  }

  async function pickViewMode(): Promise<void> {
    const strings = getStrings(vscode.env.language);
    const items = VIEW_MODES.map((mode) => ({ label: strings[`viewMode.${mode}`], mode }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: strings['viewMode.placeholder'] });
    if (picked !== undefined) await writeViewMode(picked.mode);
  }

  /**
   * Stores the new card order: every displayed record keeps its slot, the cards' slots take the new order, and a
   * source that shows nothing keeps its stored order after them.
   */
  function reorder(cardOrder: string[]): void {
    const stored = store.order();
    const displayed = sortRecords(set.records(), stored);
    const cards = displayed.filter((r) => isCard(r.state)).map((r) => r.id);
    void store.setOrder(keepUnshownSources(mergeCardOrder(displayed.map((r) => r.id), cards, cardOrder), stored));
  }

  // An id from the webview is only ever used to look up a live record.
  function handleMessage(message: WebviewMessage): void {
    switch (message.type) {
      case 'ready':
        for (const tool of set.tools) void safely(() => tool.checkHome(), Promise.resolve());
        return;
      case 'copyName': {
        // One line: a name with line breaks or tabs pasted into a terminal would run as several commands.
        const name = set.find(message.id)?.record.peerName?.replace(/\s+/g, ' ').trim();
        if (name !== undefined && name !== '') void vscode.env.clipboard.writeText(name);
        return;
      }
      case 'open': {
        // Marks the session seen, then opens it when this window can, or says why it cannot. Never starts a process.
        const found = set.find(message.id);
        if (found !== undefined) void safely(() => found.tool.open(found.record), Promise.resolve());
        return;
      }
      case 'markSeen': {
        const found = set.find(message.id);
        if (found !== undefined) void store.markSeen(found.record.id, Date.now());
        return;
      }
      case 'dismiss': {
        const found = set.find(message.id);
        if (found === undefined || safely(() => found.tool.dismiss(found.record), false)) return;
        // A question seen and left unanswered: the session joins the idle ones until it asks again.
        if (found.record.state === 'unanswered') void store.markDismissed(found.record.id, Date.now());
        // Work that may never end: the session stops waiting on what runs now, and on nothing started later.
        else if (found.record.canStopWaiting === true) void store.markWaitsAside(found.record.id, Date.now());
        return;
      }
      case 'reorder':
        reorder(message.ids);
        return;
      case 'showOthers':
        showingOthers = message.value;
        // A folder whose repository could not be read may answer now.
        if (showingOthers) repoNames.retry();
        provider.update();
        return;
    }
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsViewProvider.viewId, provider),
    provider,
    statusDisposable,
    log,
    store,
    panels,
    toolsDisposable,
    store.onDidChange(() => {
      redraw();
      // A seen mark decides "Your turn" and a set-aside mark ends an unanswered question: read again now, not at the next poll.
      for (const tool of set.tools) void safely(() => tool.refresh(), Promise.resolve());
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      /** Whether the change touches `key`, a bare key under the extension's section. */
      const affects = (key: string): boolean => event.affectsConfiguration(`${SECTION}.${key}`);
      if (affects('viewMode')) publishViewMode();
      if (affects('sessionsFrom')) showingOthers = false;
      // A tool switched on or off takes effect now, without a reload of the window.
      const switched = TOOL_FACTORIES.some((factory) => affects(enabledKey(factory)));
      const created = switched ? applyEnabled() : [];
      // A tool just created read its settings when it started.
      const restarted = set.tools.filter((tool) => !created.includes(tool) && safely(() => tool.affectedBy(affects), false));
      startTools(restarted);
      if (switched || affects('sessionsFrom')) {
        redraw();
      } else if (restarted.length === 0 && (affects('viewMode') || affects('previewDelayMs'))) {
        provider.update();
      }
    }),
    vscode.commands.registerCommand('agentRollcall.focus', () =>
      vscode.commands.executeCommand(`${SessionsViewProvider.viewId}.focus`),
    ),
    vscode.commands.registerCommand('agentRollcall.refresh', async () => {
      await Promise.all(set.tools.map((tool) => safely(() => tool.refresh(), Promise.resolve())));
    }),
    vscode.commands.registerCommand('agentRollcall.setViewMode', pickViewMode),
    ...['fromAuto', 'fromCards', 'fromRows'].map((from) =>
      vscode.commands.registerCommand(`agentRollcall.toggleViewMode.${from}`, toggleViewMode)),
  );
  publishViewMode();

  // Seen marks first, so the first records already use them (never rejects).
  await store.load();
  marksRead = true;
  startTools(set.tools);
}

export function deactivate(): void {}
