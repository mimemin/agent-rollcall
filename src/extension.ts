import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { SessionSource } from './sources/sessionSource';
import { ClaudeCodeSource } from './sources/claude/claudeSource';
import { resolveClaudeHome } from './sources/claude/paths';
import { UserStateStore } from './state/userState';
import { SessionsViewProvider } from './view/sessionsViewProvider';
import { getStrings } from './view/strings';
import { buildViewModel } from './view/viewModel';
import { VIEW_MODES, type ViewMode, type WebviewMessage } from './webview/protocol';

const SECTION = 'agentRollcall';

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration(SECTION);

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storage = context.globalStorageUri.fsPath;
  // The state store creates its folder itself; the token cache needs it to exist.
  await mkdir(storage, { recursive: true }).catch(() => undefined);

  const store = new UserStateStore(join(storage, 'state.json'));
  let home = '';
  let homeFound = true;
  /** Set once the home folder of the current source has been looked for. */
  let homeChecked = false;
  /** Set once the current source has finished its first read. */
  let firstReadDone = false;
  let source: SessionSource | undefined;
  let sourceListener: vscode.Disposable | undefined;

  const provider = new SessionsViewProvider(context.extensionUri, {
    model: () => buildViewModel({
      records: source?.getRecords() ?? [],
      order: store.order(),
      viewMode: settings().get('viewMode'),
      previewDelayMs: settings().get('previewDelayMs'),
      locale: vscode.env.language,
      now: Date.now(),
      homeFound,
      // No sessions shown as "none" before they were read: only a missing home settles it sooner.
      loaded: homeChecked && (firstReadDone || !homeFound),
    }),
    onMessage: (message) => handleMessage(message),
  });

  /** Looks for the Claude home again and redraws when the answer changed. */
  const checkHome = async (): Promise<void> => {
    const checked = home;
    const found = await stat(checked).then((s) => s.isDirectory(), () => false);
    if (checked !== home || (homeChecked && found === homeFound)) return;
    homeChecked = true;
    homeFound = found;
    provider.update();
  };

  const onRecords = (): void => {
    const liveIds = source?.getRecords().map((r) => r.id) ?? [];
    // An empty read forgets nothing: a registry that cannot be read must not cost the remembered order.
    if (liveIds.length > 0) void store.prune(liveIds);
    provider.update();
    void checkHome();
  };

  const startSource = (): void => {
    sourceListener?.dispose();
    source?.dispose();
    home = resolveClaudeHome(settings().get<string>('claudeHome'), process.env, homedir());
    const next = new ClaudeCodeSource({
      home,
      seenAt: (id) => store.seenAt(id),
      cacheFile: join(storage, 'token-cache.json'),
    });
    source = next;
    homeChecked = false;
    firstReadDone = false;
    sourceListener = next.onDidChange(onRecords);
    const firstRead = (): void => {
      if (source !== next) return;
      firstReadDone = true;
      provider.update();
    };
    void next.start().then(firstRead, firstRead);
    void checkHome();
    provider.update();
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

  function handleMessage(message: WebviewMessage): void {
    switch (message.type) {
      case 'ready':
        void checkHome();
        return;
      case 'setViewMode':
        void writeViewMode(message.mode);
        return;
      case 'copyName': {
        const name = source?.getRecords().find((r) => r.id === message.id)?.peerName;
        if (name !== undefined) void vscode.env.clipboard.writeText(name);
        return;
      }
      default:
        // 'open' (the jump), 'markSeen' and 'reorder' arrive with the tasks that build them.
        return;
    }
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsViewProvider.viewId, provider),
    provider,
    store,
    store.onDidChange(() => {
      provider.update();
      // A seen mark decides "Your turn": read again now rather than at the next poll.
      void source?.refresh();
    }),
    { dispose: () => { sourceListener?.dispose(); source?.dispose(); } },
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
