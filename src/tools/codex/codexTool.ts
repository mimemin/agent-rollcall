// Codex as a tool: its sessions read from the Codex home, the extension's ones opened through its side bar.
// Nothing is ever written under the Codex home, and no Codex process is started.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as vscode from 'vscode';
import type { SessionRecord } from '../../model/sessionRecord';
import { CodexSource } from '../../sources/codex/codexSource';
import { resolveCodexHome } from '../../sources/codex/paths';
import type { Disposable } from '../../sources/sessionSource';
import { fill, getStrings, type Strings } from '../../view/strings';
import { ClosedSessions } from '../closedSessions';
import type { OpenCheck, Tool, ToolFactory, ToolHost, ToolStatus } from '../tool';
import { CODEX_INFO } from './info';
import { atFolderRoot, checkCanOpen, CODEX_EXTENSION_ID, describeCheck, isTerminalSession, openRecord, sidebarSession } from './openSession';
import { TerminalMatcher } from './terminals';

/** The workspace storage key of the threads this window had live (ids and times only). */
const CLOSED_KEY = 'codex.closedSessions';
/** The setting that names the Codex home; a change starts the tool again. */
const HOME_SETTING = 'codexHome';
/** The view containers of the Codex extension's side bar views (its `viewsContainers`). */
const CODEX_CONTAINERS: readonly string[] = ['workbench.view.extension.codexViewContainer', 'workbench.view.extension.codexSecondaryViewContainer'];

const workspaceFolderPaths = (): string[] =>
  (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

const extensionInstalled = (): boolean => vscode.extensions.getExtension(CODEX_EXTENSION_ID) !== undefined;

class CodexTool implements Tool {
  readonly info = CODEX_INFO;
  private readonly listeners = new Set<() => void>();
  private readonly subscriptions: Disposable[];
  private home = '';
  private homeFound = true;
  private homeChecked = false;
  private firstReadDone = false;
  private source: CodexSource | undefined;
  private sourceListener: Disposable | undefined;
  private disposed = false;
  /** The terminals of this window running `codex`, as shell integration reported them since the extension started. */
  private readonly terminals = new TerminalMatcher<vscode.Terminal>(process.platform);
  /** Per window: a thread cut off by a reload or a shutdown comes back from this list as an interrupted card. */
  private readonly closedSessions: ClosedSessions;

  constructor(private readonly host: ToolHost) {
    const workspaceState = host.context.workspaceState;
    this.closedSessions = new ClosedSessions({
      storage: {
        get: () => workspaceState.get(CLOSED_KEY),
        set: (sessions) => void Promise.resolve(workspaceState.update(CLOSED_KEY, sessions)).catch(() => undefined),
      },
    });
    const w = vscode.window;
    this.subscriptions = [
      // A thread dismissed, live again or grown too old: read again so its closed card goes now.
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
      // Switching to a session's terminal marks it seen, as switching to a Claude Code tab does.
      w.onDidChangeActiveTerminal?.((t) => {
        if (t !== undefined) for (const record of this.getRecords()) if (this.terminalOf(record) === t) host.markSeen(record.id);
        // The terminal in front also says which session this window has open.
        this.fire();
      }),
    ].filter((s): s is vscode.Disposable => s !== undefined);
  }

  start(): void {
    if (this.disposed) return;
    this.sourceListener?.dispose();
    this.source?.dispose();
    const setting = this.host.setting<unknown>(HOME_SETTING);
    this.home = resolveCodexHome(typeof setting === 'string' ? setting : undefined, process.env, homedir());
    const next = new CodexSource({
      home: this.home,
      seenAt: (id) => this.host.seenAt(id),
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
    return describeCheck(check, strings, CODEX_INFO.name, record);
  }

  /**
   * Whether this window has the session open now: the terminal in front, or the one session the Codex side panel of
   * this window holds, a live one started at the root of this window's folder. True only when that is known, since
   * a wrong mark is worse than none. Never throws.
   */
  isOpenHere(record: SessionRecord): boolean {
    if (isTerminalSession(record)) {
      const terminal = this.terminalOf(record);
      return terminal !== undefined && terminal === vscode.window.activeTerminal;
    }
    // A side bar that another container hides holds its session out of view.
    if (this.host.panels?.shown(CODEX_CONTAINERS) === false) return false;
    const folders = workspaceFolderPaths();
    const installed = extensionInstalled();
    // A closed card's thread is not loaded: the side bar holds a live one, or one not known.
    const ours = (r: SessionRecord): boolean => r.state !== 'closed'
      && checkCanOpen(r, folders, installed, process.platform).canOpen && atFolderRoot(r, folders, process.platform);
    return sidebarSession(this.getRecords(), ours) === record.id;
  }

  open(record: SessionRecord): Promise<void> {
    const strings = getStrings(vscode.env.language);
    // A session that is not a terminal's opens in Codex's side bar, in front of what that part showed.
    if (!isTerminalSession(record) && this.checkCanOpen(record, strings).canOpen) this.host.panels?.noteShown(CODEX_CONTAINERS);
    return openRecord(record, {
      markSeen: (id) => this.host.markSeen(id),
      check: (r) => this.checkCanOpen(r, strings),
      exec: (command) => vscode.commands.executeCommand(command),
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

  /** A closed thread is forgotten: its card is gone for good. Any other record is the caller's. */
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
    this.closedSessions.dispose();
    this.listeners.clear();
  }

  /** Remembers the live threads this window can open for the next run; a thread live anywhere is not closed. */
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

export const CODEX_FACTORY: ToolFactory = {
  info: CODEX_INFO,
  settingsKey: 'codex',
  create: (host) => new CodexTool(host),
};
