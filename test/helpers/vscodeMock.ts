// A minimal stand-in for the `vscode` module: only what `src/extension.ts`, the tools and the view provider touch.
// Everything the extension does to the editor is recorded in `mock`, so a test can read it back.
// Use with `vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode)`.

type Listener = (...args: unknown[]) => unknown;

const disposable = (): { dispose(): void } => ({ dispose: () => undefined });
const event = (): ((listener: Listener) => { dispose(): void }) => () => disposable();

/** What the extension did, and the settings it reads. Reset with `resetMock()`. */
export const mock = {
  settings: {} as Record<string, unknown>,
  commands: new Map<string, Listener>(),
  executed: [] as { command: string; args: unknown[] }[],
  providers: new Map<string, { resolveWebviewView(view: unknown): void }>(),
  clipboard: [] as string[],
  infos: [] as string[],
  warnings: [] as string[],
  /** The window's workspace folders, as file system paths. */
  folders: [] as string[],
  /** Whether the official Claude Code extension counts as installed. */
  officialInstalled: false,
  /** The active tab of the active editor group. */
  activeTab: undefined as unknown,
  /** The terminal in front. */
  activeTerminal: undefined as unknown,
  /** Tabs open in the editor group besides the one in front. */
  tabs: [] as unknown[],
  /** Runs when a command is executed, to play the workbench's part; a throw is the command failing. */
  onExecute: undefined as ((command: string) => void) | undefined,
  /** What `env.openExternal` answers. */
  externalResult: true,
  /** Listeners of the tab and tab-group events. */
  tabListeners: new Set<Listener>(),
  /** Listeners of `workspace.onDidChangeConfiguration`. */
  configListeners: new Set<Listener>(),
  /** The extension's own status bar item, with what the extension set on it. */
  statusItem: undefined as { text?: string } | undefined,
  /** The window tabs in the status bar that exist now, in the order they were created. */
  tabItems: [] as { id: string; text?: string; tooltip?: unknown; command?: unknown }[],
  /** The lines the extension wrote to its output channel. */
  logLines: [] as string[],
};

export function resetMock(settings: Record<string, unknown> = {}): void {
  mock.settings = settings;
  mock.commands.clear();
  mock.executed = [];
  mock.providers.clear();
  mock.clipboard = [];
  mock.infos = [];
  mock.warnings = [];
  mock.folders = [];
  mock.officialInstalled = false;
  mock.activeTab = undefined;
  mock.activeTerminal = undefined;
  mock.tabs = [];
  mock.onExecute = undefined;
  mock.externalResult = true;
  mock.tabListeners.clear();
  mock.configListeners.clear();
  mock.statusItem = undefined;
  mock.tabItems = [];
  mock.logLines = [];
}

/** Sets the full `key` ('agentRollcall.claudeHome') to `value` and reports the change as VS Code does. */
export function changeSetting(key: string, value: unknown): void {
  mock.settings[key] = value;
  // VS Code counts a change as affecting the key itself and every section above it.
  const event = { affectsConfiguration: (section: string) => key === section || key.startsWith(`${section}.`) };
  for (const listener of [...mock.configListeners]) listener(event);
}

/** Makes `tab` the active one and reports the change as VS Code does, through the tab events. */
export function switchTab(tab: unknown): void {
  mock.activeTab = tab;
  for (const listener of [...mock.tabListeners]) listener();
}

const tabEvent = (listener: Listener): { dispose(): void } => {
  mock.tabListeners.add(listener);
  return { dispose: () => mock.tabListeners.delete(listener) };
};

class Uri {
  private constructor(readonly scheme: string, readonly fsPath: string) {}
  static file(path: string): Uri { return new Uri('file', path); }
  static parse(value: string): Uri { return new Uri(value.split(':')[0] ?? '', value); }
  static joinPath(base: Uri, ...parts: string[]): Uri { return new Uri(base.scheme, [base.fsPath, ...parts].join('/')); }
  toString(): string { return `${this.scheme}:${this.fsPath}`; }
}

class MarkdownString {
  value = '';
  isTrusted: unknown;
  supportHtml = false;
  constructor(value = '') { this.value = value; }
  appendText(text: string): this { this.value += text; return this; }
  appendMarkdown(text: string): this { this.value += text; return this; }
}

/** A webview view as VS Code would hand it to the provider; `posted` holds every message sent to the page. */
export function fakeWebviewView(): {
  view: unknown; posted: unknown[]; send(message: unknown): void;
} {
  const posted: unknown[] = [];
  let receive: Listener | undefined;
  const view = {
    visible: true,
    badge: undefined as unknown,
    webview: {
      options: {}, html: '', cspSource: 'vscode-resource:',
      asWebviewUri: (uri: Uri) => uri,
      postMessage: (message: unknown) => { posted.push(message); return Promise.resolve(true); },
      onDidReceiveMessage: (listener: Listener) => { receive = listener; return disposable(); },
    },
    onDidDispose: () => disposable(),
  };
  return { view, posted, send: (message) => receive?.(message) };
}

export const vscode = {
  Uri,
  MarkdownString,
  ThemeColor: class { constructor(readonly id: string) {} },
  TabInputWebview: class { constructor(readonly viewType: string) {} },
  TabInputChat: class {},
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  env: {
    language: 'en',
    uriScheme: 'vscode',
    clipboard: { writeText: (text: string) => { mock.clipboard.push(text); return Promise.resolve(); } },
    openExternal: () => Promise.resolve(mock.externalResult),
  },
  workspace: {
    get workspaceFolders(): { uri: Uri }[] | undefined {
      return mock.folders.length === 0 ? undefined : mock.folders.map((path) => ({ uri: Uri.file(path) }));
    },
    getConfiguration: (section: string) => ({
      get: (key: string) => mock.settings[`${section}.${key}`],
      inspect: () => undefined,
      // A written setting is reported like any other change.
      update: (key: string, value: unknown) => { changeSetting(`${section}.${key}`, value); return Promise.resolve(); },
    }),
    onDidChangeConfiguration: (listener: Listener) => {
      mock.configListeners.add(listener);
      return { dispose: () => mock.configListeners.delete(listener) };
    },
    onDidChangeWorkspaceFolders: event(),
  },
  extensions: { getExtension: () => (mock.officialInstalled ? {} : undefined), onDidChange: event() },
  window: {
    createStatusBarItem: (id?: string) => {
      if (id !== undefined && id.startsWith('agentRollcall.window.')) {
        const tab = { id, show: () => undefined, dispose: () => { mock.tabItems = mock.tabItems.filter((t) => t !== tab); } };
        mock.tabItems.push(tab);
        return tab;
      }
      const item: { text?: string; show(): void; dispose(): void } = { show: () => undefined, dispose: () => undefined };
      mock.statusItem = item;
      return item;
    },
    createOutputChannel: () => ({
      info: (line: string) => { mock.logLines.push(line); }, warn: (line: string) => { mock.logLines.push(line); }, dispose: () => undefined,
    }),
    registerWebviewViewProvider: (id: string, provider: { resolveWebviewView(view: unknown): void }) => {
      mock.providers.set(id, provider);
      return disposable();
    },
    showInformationMessage: (message: string) => { mock.infos.push(message); return Promise.resolve(undefined); },
    showWarningMessage: (message: string) => { mock.warnings.push(message); return Promise.resolve(undefined); },
    showQuickPick: () => Promise.resolve(undefined),
    get activeTerminal(): unknown { return mock.activeTerminal; },
    tabGroups: {
      get activeTabGroup(): { activeTab: unknown } { return { activeTab: mock.activeTab }; },
      /** One editor group, with the active tab in front and the other tabs behind it. */
      get all(): { activeTab: unknown; tabs: unknown[] }[] {
        return [{ activeTab: mock.activeTab, tabs: [...(mock.activeTab === undefined ? [] : [mock.activeTab]), ...mock.tabs] }];
      },
      onDidChangeTabs: tabEvent,
      onDidChangeTabGroups: tabEvent,
    },
  },
  commands: {
    registerCommand: (command: string, callback: Listener) => {
      mock.commands.set(command, callback);
      return { dispose: () => mock.commands.delete(command) };
    },
    executeCommand: (command: string, ...args: unknown[]) => {
      mock.executed.push({ command, args });
      mock.onExecute?.(command);
      return Promise.resolve(undefined);
    },
  },
};
