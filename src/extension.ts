import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { isCard, mergeCardOrder, sortRecords } from './model/order';
import { UserStateStore } from './state/userState';
import { TOOL_FACTORIES } from './tools';
import type { Disposable } from './sources/sessionSource';
import type { Tool, ToolFactory, ToolHost } from './tools/tool';
import { ToolSet } from './tools/toolSet';
import { SessionsViewProvider } from './view/sessionsViewProvider';
import { buildStatus, OPEN_PANEL_COMMAND, toTooltip } from './view/statusBar';
import { getStrings } from './view/strings';
import { buildViewModel } from './view/viewModel';
import { VIEW_MODES, type ViewMode, type WebviewMessage } from './webview/protocol';

const SECTION = 'agentRollcall';

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration(SECTION);

/** The tool's on/off setting, under `agentRollcall`. */
const enabledKey = (factory: ToolFactory): string => `${factory.settingsKey}.enabled`;

/** A tool is on unless its setting is exactly false. */
const isEnabled = (factory: ToolFactory): boolean => settings().get(enabledKey(factory)) !== false;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storage = context.globalStorageUri.fsPath;
  // The state store creates its folder itself; the token cache needs it to exist.
  await mkdir(storage, { recursive: true }).catch(() => undefined);

  const store = new UserStateStore(join(storage, 'state.json'));
  const host: ToolHost = {
    context,
    storage,
    seenAt: (id) => store.seenAt(id),
    dismissedAt: (id) => store.dismissedAt(id),
    markSeen: (id) => void store.markSeen(id, Date.now()),
    setting: <T>(key: string) => settings().get<T>(key),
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
   * that are off, and rebuilds the set in factory order. Returns the tools it created.
   */
  function applyEnabled(): Tool[] {
    if (toolsDisposed) return [];
    const created: Tool[] = [];
    for (const factory of TOOL_FACTORIES) {
      const on = isEnabled(factory);
      if (on && !running.has(factory)) {
        const tool = factory.create(host);
        running.set(factory, { tool, listener: tool.onDidChange(onToolChange) });
        created.push(tool);
      } else if (!on) {
        stopTool(factory);
      }
    }
    set = new ToolSet(TOOL_FACTORIES.flatMap((factory) => running.get(factory)?.tool ?? []));
    if (marksRead) for (const tool of created) tool.start();
    return created;
  }

  /** Disposes the factory's tool, if it runs, with the listener attached to it. */
  function stopTool(factory: ToolFactory): void {
    const current = running.get(factory);
    if (current === undefined) return;
    running.delete(factory);
    current.listener.dispose();
    current.tool.dispose();
  }

  const toolsDisposable = {
    dispose: (): void => {
      toolsDisposed = true;
      for (const factory of running.keys()) stopTool(factory);
      set = new ToolSet([]);
    },
  };

  applyEnabled();

  const provider = new SessionsViewProvider(context.extensionUri, {
    model: () => buildViewModel({
      records: set.records(),
      order: store.order(),
      viewMode: settings().get('viewMode'),
      previewDelayMs: settings().get('previewDelayMs'),
      locale: vscode.env.language,
      now: Date.now(),
      homeFound: set.homeFound(),
      lookedFor: set.names(),
      loaded: set.loaded(),
      check: (record) => set.checkCanOpen(record, getStrings(vscode.env.language)),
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
    const status = buildStatus(set.records(), strings, store.order(), set.loaded());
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

  async function pickViewMode(): Promise<void> {
    const strings = getStrings(vscode.env.language);
    const items = VIEW_MODES.map((mode) => ({ label: strings[`viewMode.${mode}`], mode }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: strings['viewMode.placeholder'] });
    if (picked !== undefined) await writeViewMode(picked.mode);
  }

  /** Stores the new card order: every displayed record keeps its slot, the cards' slots take the new order. */
  function reorder(cardOrder: string[]): void {
    const displayed = sortRecords(set.records(), store.order());
    const cards = displayed.filter((r) => isCard(r.state)).map((r) => r.id);
    void store.setOrder(mergeCardOrder(displayed.map((r) => r.id), cards, cardOrder));
  }

  // An id from the webview is only ever used to look up a live record.
  function handleMessage(message: WebviewMessage): void {
    switch (message.type) {
      case 'ready':
        for (const tool of set.tools) void tool.checkHome();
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
        if (found !== undefined) void found.tool.open(found.record);
        return;
      }
      case 'markSeen': {
        const found = set.find(message.id);
        if (found !== undefined) void store.markSeen(found.record.id, Date.now());
        return;
      }
      case 'dismiss': {
        const found = set.find(message.id);
        if (found === undefined || found.tool.dismiss(found.record)) return;
        // A question seen and left unanswered: the session joins the idle ones until it asks again.
        if (found.record.state === 'unanswered') void store.markDismissed(found.record.id, Date.now());
        return;
      }
      case 'reorder':
        reorder(message.ids);
        return;
    }
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsViewProvider.viewId, provider),
    provider,
    statusDisposable,
    store,
    toolsDisposable,
    store.onDidChange(() => {
      redraw();
      // A seen mark decides "Your turn" and a set-aside mark ends an unanswered question: read again now, not at the next poll.
      for (const tool of set.tools) void tool.refresh();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      const affects = (key: string): boolean => event.affectsConfiguration(key);
      // A tool switched on or off takes effect now, without a reload of the window.
      const switched = TOOL_FACTORIES.some((factory) => affects(`${SECTION}.${enabledKey(factory)}`));
      const created = switched ? applyEnabled() : [];
      // A tool just created read its settings when it started.
      const restarted = set.tools.filter((tool) => !created.includes(tool) && tool.affectedBy(affects));
      for (const tool of restarted) tool.start();
      if (switched) {
        redraw();
      } else if (restarted.length === 0 && (affects(`${SECTION}.viewMode`) || affects(`${SECTION}.previewDelayMs`))) {
        provider.update();
      }
    }),
    vscode.commands.registerCommand('agentRollcall.focus', () =>
      vscode.commands.executeCommand(`${SessionsViewProvider.viewId}.focus`),
    ),
    vscode.commands.registerCommand('agentRollcall.refresh', async () => {
      await Promise.all(set.tools.map((tool) => tool.refresh()));
    }),
    vscode.commands.registerCommand('agentRollcall.setViewMode', pickViewMode),
  );

  // Seen marks first, so the first records already use them (never rejects).
  await store.load();
  marksRead = true;
  for (const tool of set.tools) tool.start();
}

export function deactivate(): void {}
