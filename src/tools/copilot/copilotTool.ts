// GitHub Copilot as a tool: its sessions read from the Copilot home, opened where they live: chat tab, Chat view or terminal.
// Nothing is ever written under the Copilot home, no message is sent and no Copilot process is started.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import type { SessionRecord } from '../../model/sessionRecord';
import { CopilotSource } from '../../sources/copilot/copilotSource';
import { resolveCopilotHome } from '../../sources/copilot/paths';
import type { Disposable } from '../../sources/sessionSource';
import { fill, getStrings, type Strings } from '../../view/strings';
import type { OpenCheck, Tool, ToolFactory, ToolHost, ToolStatus } from '../tool';
import { TerminalMatcher } from '../terminalMatcher';
import { COPILOT_INFO } from './info';
import {
  CHAT_VIEW_FOCUS_COMMAND, checkCanOpen, COPILOT_EXTENSION_ID, describeCheck, isLive, isTerminalSession, LINK_SETTING,
  MOVE_TO_CHAT_VIEW_COMMAND, openChatSession, openRecord, PICK_SESSION_COMMAND, SESSION_SCHEME, sessionLink, type ChatPlaces,
} from './openSession';
import { isCopilotCommand } from './terminals';

/** The setting that names the Copilot home; a change starts the tool again. */
const HOME_SETTING = 'copilotHome';

const workspaceFolderPaths = (): string[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

const extensionInstalled = (): boolean => vscode.extensions.getExtension(COPILOT_EXTENSION_ID) !== undefined;

/** Whether `tab` is a chat tab. The oldest supported VS Code's typings lack the class; without it a session just stays a tab. */
function isChatTab(tab: vscode.Tab | undefined): tab is vscode.Tab {
  const input = (vscode as unknown as { TabInputChat?: new () => object }).TabInputChat;
  return tab !== undefined && input !== undefined && tab.input instanceof input;
}

const chatTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter(isChatTab);
const hasChatTabTitled = (title: string): boolean => chatTabs().some((tab) => tab.label === title);

/** What a link can name to reach this window: its workspace file, else its only folder. */
function linkTarget(): string | undefined {
  const file = vscode.workspace.workspaceFile;
  if (file !== undefined) return file.scheme === 'file' ? file.fsPath : undefined;
  const folders = vscode.workspace.workspaceFolders ?? [];
  const only = folders.length === 1 ? folders[0] : undefined;
  return only?.uri.scheme === 'file' ? only.uri.fsPath : undefined;
}

const CHAT_PLACES: Omit<ChatPlaces<vscode.Tab>, 'linksSessions' | 'openByLink'> = {
  chatTabs,
  hasChatTabTitled,
  showChatView: () => vscode.commands.executeCommand(CHAT_VIEW_FOCUS_COMMAND),
  pickSession: () => vscode.commands.executeCommand(PICK_SESSION_COMMAND),
  activeChatTab: () => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    return isChatTab(tab) ? tab : undefined;
  },
  // Not a preview: that would take the place of a file being previewed in the group.
  openTab: (sessionId) => vscode.commands.executeCommand(
    'vscode.open', vscode.Uri.from({ scheme: SESSION_SCHEME, path: `/${sessionId}` }), { preview: false },
  ),
  moveToChatView: () => vscode.commands.executeCommand(MOVE_TO_CHAT_VIEW_COMMAND),
  closeTab: (tab) => vscode.window.tabGroups.close(tab),
};

class CopilotTool implements Tool {
  readonly info = COPILOT_INFO;
  private readonly listeners = new Set<() => void>();
  private readonly subscriptions: Disposable[];
  private home = '';
  private homeFound = true;
  private homeChecked = false;
  private firstReadDone = false;
  private source: CopilotSource | undefined;
  private sourceListener: Disposable | undefined;
  private disposed = false;
  /** The terminals of this window running `copilot`, as shell integration reported them since the extension started. */
  private readonly terminals = new TerminalMatcher<vscode.Terminal>(process.platform, isCopilotCommand);

  constructor(private readonly host: ToolHost) {
    const w = vscode.window;
    this.subscriptions = [
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.fire()),
      vscode.extensions.onDidChange(() => this.fire()),
      // Older hosts and test doubles may lack these events: the terminal sessions then stay unmatched.
      w.onDidStartTerminalShellExecution?.((e) => {
        this.terminals.started(e.terminal, e.execution.commandLine.value, e.execution.cwd?.fsPath, Date.now());
        this.fire();
      }),
      w.onDidEndTerminalShellExecution?.((e) => {
        this.terminals.ended(e.terminal);
        this.fire();
      }),
      w.onDidCloseTerminal?.((t) => {
        this.terminals.ended(t);
        this.fire();
      }),
      // Switching to a session's terminal marks it seen, as for the other tools.
      w.onDidChangeActiveTerminal?.((t) => {
        if (t !== undefined) for (const record of this.getRecords()) if (this.terminalOf(record) === t) host.markSeen(record.id);
      }),
    ].filter((s): s is vscode.Disposable => s !== undefined);
  }

  start(): void {
    if (this.disposed) return;
    this.sourceListener?.dispose();
    this.source?.dispose();
    const setting = this.host.setting<unknown>(HOME_SETTING);
    this.home = resolveCopilotHome(typeof setting === 'string' ? setting : undefined, process.env, homedir());
    const next = new CopilotSource({
      home: this.home,
      seenAt: (id) => this.host.seenAt(id),
      dismissedAt: (id) => this.host.dismissedAt(id),
    });
    this.source = next;
    this.homeChecked = false;
    this.firstReadDone = false;
    this.sourceListener = next.onDidChange(() => {
      this.firstReadDone = true;
      this.fire();
      void this.checkHome();
    });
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

  status(): ToolStatus {
    const format = this.source?.formatNotes();
    return { homeFound: this.homeFound, loaded: this.homeChecked && (this.firstReadDone || !this.homeFound), ...(format === undefined ? {} : { format }) };
  }

  onDidChange(listener: () => void): Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck {
    const check = checkCanOpen(record, workspaceFolderPaths(), extensionInstalled(), process.platform, this.terminalOf(record) !== undefined);
    const chatViewOnly = !isTerminalSession(record) && isLive(record) && this.linkTarget() === undefined
      && (record.title === undefined || !hasChatTabTitled(record.title));
    return describeCheck(check, strings, COPILOT_INFO.name, chatViewOnly);
  }

  open(record: SessionRecord): Promise<void> {
    const strings = getStrings(vscode.env.language);
    return openRecord(record, {
      markSeen: (id) => this.host.markSeen(id),
      check: (r) => this.checkCanOpen(r, strings),
      openChat: (session) => openChatSession(session, this.chatPlaces()),
      showTerminal: (r) => {
        const terminal = this.terminalOf(r);
        terminal?.show(false);
        return terminal !== undefined;
      },
      inform: (message) => void vscode.window.showInformationMessage(message),
      warn: (message) => void vscode.window.showWarningMessage(message),
      failedText: (title) => fill(strings['open.failed'], title),
    });
  }

  /** Where a link to this window points, when the user's setting allows opening by link. */
  private linkTarget(): string | undefined {
    return this.host.setting<unknown>(LINK_SETTING) === true ? linkTarget() : undefined;
  }

  private chatPlaces(): ChatPlaces<vscode.Tab> {
    return {
      ...CHAT_PLACES,
      linksSessions: () => this.linkTarget() !== undefined,
      openByLink: (sessionId) => {
        const target = this.linkTarget();
        const link = target === undefined ? undefined : sessionLink(vscode.env.uriScheme, target, sessionId);
        return link === undefined ? Promise.resolve(false) : vscode.env.openExternal(vscode.Uri.from(link));
      },
    };
  }

  /** Copilot has no closed cards: the × is the panel's own. */
  dismiss(): boolean {
    return false;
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
    this.listeners.clear();
  }

  /** The terminal a terminal session runs in, when exactly one terminal of this window fits it. */
  private terminalOf(record: SessionRecord): vscode.Terminal | undefined {
    return isTerminalSession(record) ? this.terminals.find(record.cwd, record.startedAt) : undefined;
  }

  private fire(): void {
    if (this.disposed) return;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One listener's fault never stops the others.
      }
    }
  }
}

export const COPILOT_FACTORY: ToolFactory = {
  info: COPILOT_INFO,
  settingsKey: 'copilot',
  create: (host) => new CopilotTool(host),
};
