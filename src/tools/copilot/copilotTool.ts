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
import { ClosedSessions } from '../closedSessions';
import { clickPending, panelSessions, type Opened } from '../openHere';
import type { OpenCheck, Tool, ToolFactory, ToolHost, ToolStatus } from '../tool';
import { windowStateDb, WindowStateWatch } from '../windowState';
import { TerminalMatcher } from '../terminalMatcher';
import { agentHostDbPaths, findHostSession, findSdkSession, HostRecord, hostSessionLink } from './agentHost';
import { CHAT_VIEW_CONTAINER, CHAT_VIEW_KEY, chatViewOwner } from './chatView';
import { COPILOT_INFO } from './info';
import {
  CHAT_VIEW_FOCUS_COMMAND, checkCanOpen, COPILOT_EXTENSION_ID, describeCheck, isTerminalSession, openChatSession, openRecord,
  PICK_SESSION_COMMAND, type ChatPlaces,
} from './openSession';
import { isCopilotCommand } from './terminals';

/** The setting that names the Copilot home; a change starts the tool again. */
const HOME_SETTING = 'copilotHome';
/** The workspace storage key of the sessions this window had live (ids and times only). */
const CLOSED_KEY = 'copilot.closedSessions';

const workspaceFolderPaths = (): string[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

const extensionInstalled = (): boolean => vscode.extensions.getExtension(COPILOT_EXTENSION_ID) !== undefined;

/** What opening a Chat view session asks of the window: VS Code's own commands. */
const WINDOW_PLACES: Omit<ChatPlaces, 'hostLink' | 'openLink'> = {
  showChatView: () => vscode.commands.executeCommand(CHAT_VIEW_FOCUS_COMMAND),
  pickSession: () => vscode.commands.executeCommand(PICK_SESSION_COMMAND),
};

// No options: with any, VS Code opens an editor for the link and never asks the opener that knows it.
const openLink = (link: string): Thenable<unknown> => vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(link));

/**
 * Whether no chat tab can be showing the session: there is a title to tell tabs apart by, the host knows chat tabs
 * (the oldest supported VS Code's typings lack `TabInputChat`), and none carries the title.
 */
function surelyNoChatTab(title: string | undefined): boolean {
  const chat = (vscode as unknown as { TabInputChat?: new () => object }).TabInputChat;
  return title !== undefined && chat !== undefined
    && !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof chat && tab.label === title));
}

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
  /** What VS Code itself records of its Chat view sessions: which are unread, and their titles. */
  private readonly hostRecord: HostRecord;
  /** What VS Code saved of its Chat view: the agent-host session it shows (`<provider>:/<hostId>`). */
  private readonly windowState: WindowStateWatch<string | undefined>;
  /** The session on disk that the saved Chat view shows. */
  private viewSession: string | undefined;
  /** The session last shown from a card in the Chat view, while it still decides. */
  private opened: Opened | undefined;
  /** Per window: a session cut off by a reload or a shutdown comes back from this list as an interrupted card. */
  private readonly closedSessions: ClosedSessions;

  constructor(private readonly host: ToolHost) {
    const workspaceState = host.context.workspaceState;
    this.closedSessions = new ClosedSessions({
      storage: {
        get: () => workspaceState.get(CLOSED_KEY),
        set: (sessions) => void Promise.resolve(workspaceState.update(CLOSED_KEY, sessions)).catch(() => undefined),
      },
    });
    this.hostRecord = new HostRecord(agentHostDbPaths(host.storage));
    // Only the session is taken from the Chat view's saved state, which also holds the user's unsent text.
    this.windowState = new WindowStateWatch(
      windowStateDb(host.context.storageUri?.fsPath),
      [CHAT_VIEW_KEY],
      (values) => chatViewOwner(values.get(CHAT_VIEW_KEY)),
      (valueChanged) => this.onWindowState(valueChanged),
    );
    const w = vscode.window;
    this.subscriptions = [
      // A session dismissed, live again or grown too old: read again so its closed card goes now.
      this.closedSessions.onDidChange(() => void this.source?.refresh()),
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
        // The terminal in front also says which session this window has open.
        this.fire();
      }),
    ].filter((s): s is vscode.Disposable => s !== undefined);
  }

  start(): void {
    if (this.disposed) return;
    this.windowState.start();
    this.sourceListener?.dispose();
    this.source?.dispose();
    const setting = this.host.setting<unknown>(HOME_SETTING);
    this.home = resolveCopilotHome(typeof setting === 'string' ? setting : undefined, process.env, homedir());
    const next = new CopilotSource({
      home: this.home,
      seenAt: (id) => this.host.seenAt(id),
      unread: (fresh) => this.hostRecord.unread(fresh),
      titles: () => this.hostRecord.titles(),
      dismissedAt: (id) => this.host.dismissedAt(id),
      closed: () => this.closedSessions.closed(),
    });
    this.source = next;
    this.homeChecked = false;
    this.firstReadDone = false;
    this.sourceListener = next.onDidChange(() => {
      this.firstReadDone = true;
      this.observeLive();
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
    return describeCheck(check, strings, COPILOT_INFO.name);
  }

  /**
   * Whether this window has the session open now: the terminal in front, or the session VS Code's Chat view shows.
   * True only when that is known, since a wrong mark is worse than none. Never throws.
   */
  isOpenHere(record: SessionRecord): boolean {
    if (isTerminalSession(record)) {
      const terminal = this.terminalOf(record);
      return terminal !== undefined && terminal === vscode.window.activeTerminal;
    }
    if (!checkCanOpen(record, workspaceFolderPaths(), extensionInstalled(), process.platform).canOpen) return false;
    // A Chat view that another container hides holds its session out of view.
    const saved = this.viewSession === undefined || this.host.panels?.shown([CHAT_VIEW_CONTAINER]) === false ? [] : [this.viewSession];
    return panelSessions(saved, this.windowState.snapshot().writtenAt, this.opened).includes(record.sessionId);
  }

  open(record: SessionRecord): Promise<void> {
    return this.openNow(record).then(() => this.fire());
  }

  private openNow(record: SessionRecord): Promise<void> {
    const strings = getStrings(vscode.env.language);
    return openRecord(record, {
      markSeen: (id) => this.host.markSeen(id),
      check: (r) => this.checkCanOpen(r, strings),
      openChat: (session) => openChatSession(session, {
        ...WINDOW_PLACES,
        hostLink: (id) => this.hostLink(id),
        openLink: async (link) => {
          await openLink(link);
          // Shown in the Chat view, the session is there before VS Code saves the view's state again. A session that
          // has a chat tab is shown in its tab, which is not seen.
          if (surelyNoChatTab(session.title)) {
            this.opened = { sessionId: session.sessionId, at: Date.now() };
            this.host.panels?.noteShown([CHAT_VIEW_CONTAINER]);
          }
        },
      }),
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

  /**
   * The link to the session VS Code's agent host has for the session on disk. Asked of VS Code's own database at
   * each click, read only: the records are VS Code's to change.
   */
  private hostLink(sessionId: string): string | undefined {
    const owner = findHostSession(agentHostDbPaths(this.host.storage), sessionId);
    return owner === undefined ? undefined : hostSessionLink(owner);
  }

  /** A new save of the window redraws when the Chat view's session changed, or when the save ends a click. */
  private onWindowState(valueChanged: boolean): void {
    const hadClick = this.opened !== undefined;
    const before = this.viewSession;
    if (!clickPending(this.windowState.snapshot().writtenAt, this.opened)) this.opened = undefined;
    // Asked again at a save while the session is not found: its chat row may be written after the view's state.
    if (valueChanged || this.viewSession === undefined) {
      // VS Code names the session the agent host's way; the cards go by the id on disk.
      const owner = this.windowState.snapshot().value;
      this.viewSession = owner === undefined ? undefined : findSdkSession(agentHostDbPaths(this.host.storage), owner);
    }
    if (valueChanged || hadClick || this.viewSession !== before) this.fire();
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

  /** Remembers the live sessions this window can open for the next run; a session live anywhere is not closed. */
  private observeLive(): void {
    const running = this.getRecords().filter((r) => r.state !== 'closed');
    const strings = getStrings(vscode.env.language);
    this.closedSessions.observe(running.filter((r) => this.checkCanOpen(r, strings).canOpen), running.map((r) => r.sessionId));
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
