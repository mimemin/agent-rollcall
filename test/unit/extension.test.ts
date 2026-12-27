// Activation against a stand-in `vscode` module and a synthetic Claude home; never the real one.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import pkg from '../../package.json';
import { activate } from '../../src/extension';
import { TranscriptReader, type TranscriptSummary } from '../../src/sources/claude/transcript';
import { UserStateStore } from '../../src/state/userState';
import { WindowRegistry } from '../../src/state/windowRegistry';
import { comparable } from '../../src/tools/folders';
import { CLAUDE_FACTORY } from '../../src/tools/claude/claudeTool';
import type { Tool } from '../../src/tools/tool';
import { buildStatus } from '../../src/view/statusBar';
import { fill, getStrings } from '../../src/view/strings';
import type { HostMessage } from '../../src/webview/protocol';
import { agentStopped, assistantText, assistantToolUse, backgroundStarted, makeClaudeHome, userPrompt, type FakeSession } from '../helpers/claudeHome';
import { changeSetting, fakeWebviewView, mock, resetMock, vscode } from '../helpers/vscodeMock';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

/** 2026-11-11T09:00:00Z plus `s` seconds. */
const at = (s: number): number => Date.UTC(2026, 10, 11, 9, 0, 0) + s * 1000;
const SESSION = '00000000-0000-4000-8000-000000000001';
/** Generous for a slow CI runner; `waitFor` returns as soon as the condition holds. */
const WAIT = { timeout: 5000 };

afterEach(() => {
  vi.restoreAllMocks();
});

/** Activates the extension on a fake home holding one session; everything is disposed when the test ends. */
async function activated(
  name: string | null = 'webshop-01',
  options: {
    pid?: number; remembered?: unknown; folders?: string[]; lastText?: string;
    /** Sessions besides the first one. */
    more?: FakeSession[];
    /** The card order stored before activation. */
    order?: string[];
    /** Settings besides the Claude home and the preview delay. */
    settings?: Record<string, unknown>;
  } = {},
): Promise<{ posted: unknown[]; send(message: unknown): void; workspace: Map<string, unknown>; view: { badge?: unknown }; home: string; storage: string }> {
  const made = await makeClaudeHome([...(name === null ? [] : [{
    pid: options.pid ?? process.pid, sessionId: SESSION, name, status: 'idle' as const,
    transcript: [userPrompt('Fix the cart total.', at(1)), assistantText('m1', options.lastText ?? 'The cart total is fixed.', at(2))],
  }]), ...(options.more ?? [])]);
  onTestFinished(made.cleanup);
  const storage = await mkdtemp(join(tmpdir(), 'rollcall-storage-'));
  // The window registry may still be finishing a write as the test ends.
  onTestFinished(() => rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  if (options.order !== undefined) {
    await writeFile(join(storage, 'state.json'), JSON.stringify({ version: 1, baselineAt: at(0), seen: {}, order: options.order }), 'utf8');
  }
  resetMock({
    // These tests are about one tool: the others are off unless a test turns them on.
    'agentRollcall.claudeHome': made.home, 'agentRollcall.codexHome': join(made.home, 'no-codex-here'), 'agentRollcall.codex.enabled': false,
    'agentRollcall.copilotHome': join(made.home, 'no-copilot-here'), 'agentRollcall.copilot.enabled': false,
    'agentRollcall.previewDelayMs': 350, ...options.settings,
  });

  // With folders given, the window has them open and the official extension installed.
  mock.folders = options.folders ?? [];
  mock.officialInstalled = options.folders !== undefined;
  const workspace = new Map<string, unknown>(options.remembered === undefined ? [] : [['closedSessions', options.remembered]]);
  const context = {
    subscriptions: [] as { dispose(): void }[],
    workspaceState: {
      get: (key: string): unknown => workspace.get(key),
      update: (key: string, value: unknown): Promise<void> => { workspace.set(key, value); return Promise.resolve(); },
    },
    globalStorageUri: vscode.Uri.file(storage),
    extensionUri: vscode.Uri.file(join(storage, 'extension')),
  };
  onTestFinished(() => { for (const d of context.subscriptions) d.dispose(); });
  await activate(context as never);

  const { view, posted, send } = fakeWebviewView();
  mock.providers.get('agentRollcall.sessions')?.resolveWebviewView(view);
  return { posted, send, workspace, view: view as { badge?: unknown }, home: made.home, storage };
}

const models = (posted: unknown[]): HostMessage['model'][] =>
  posted.filter((m): m is HostMessage => (m as HostMessage).type === 'model').map((m) => m.model);

describe('activate', () => {
  it('registers exactly the commands the manifest contributes', async () => {
    await activated();

    expect([...mock.commands.keys()].sort()).toEqual(pkg.contributes.commands.map((c) => c.command).sort());
  });

  it('shows the cards as soon as the first records arrive, before every transcript has been read', async () => {
    // The transcript read never finishes, so the source's first pass (and start()) never ends.
    let release: (() => void) | undefined;
    vi.spyOn(TranscriptReader.prototype, 'refresh').mockImplementation(
      () => new Promise<TranscriptSummary>((resolve) => { release = () => resolve({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turnEnded: false, taskCalls: [] }); }),
    );
    onTestFinished(() => release?.());

    const { posted } = await activated();

    const shown = (): HostMessage['model'] | undefined => models(posted).find((m) => m.loaded && m.records.length > 0);
    await vi.waitFor(() => expect(shown()).toBeDefined(), WAIT);

    expect(release).toBeDefined();
    expect(shown()?.records[0]).toMatchObject({ sessionId: SESSION, loading: true });
  });

  it('settles the empty state when the first read finds no session', async () => {
    const { posted } = await activated(null);

    await vi.waitFor(() => expect(models(posted).some((m) => m.loaded)).toBe(true), WAIT);
    expect(models(posted).find((m) => m.loaded)).toMatchObject({ records: [], homeFound: true });
  });

  it('copies the peer name on one line', async () => {
    const { send } = await activated('webshop\n\t  01 ');

    await vi.waitFor(() => {
      send({ type: 'copyName', id: `claude-code:${SESSION}` });
      expect(mock.clipboard.at(-1)).toBe('webshop 01');
    }, WAIT);
  });
});

describe('a tool that fails', () => {
  it('is skipped when it cannot be created: the panel still shows the empty state', async () => {
    vi.spyOn(CLAUDE_FACTORY, 'create').mockImplementation(() => { throw new Error('broken tool'); });

    const { posted } = await activated();

    expect(mock.providers.has('agentRollcall.sessions')).toBe(true);
    await vi.waitFor(() => expect(models(posted).at(-1)).toMatchObject({ records: [], lookedFor: [], loaded: true }), WAIT);
  });

  it('is left out when it cannot start, and a refresh that rejects is caught', async () => {
    const create = CLAUDE_FACTORY.create;
    const tools: Tool[] = [];
    vi.spyOn(CLAUDE_FACTORY, 'create').mockImplementation((host) => {
      const tool = create(host);
      tool.start = () => { throw new Error('cannot start'); };
      tool.refresh = () => Promise.reject(new Error('cannot read'));
      const dispose = tool.dispose.bind(tool);
      tool.dispose = vi.fn(dispose);
      tools.push(tool);
      return tool;
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    onTestFinished(() => { process.off('unhandledRejection', onUnhandled); });

    const { posted } = await activated();
    await new Promise((resolve) => setImmediate(resolve));

    expect(unhandled).toEqual([]);
    expect(tools[0]?.dispose).toHaveBeenCalled();
    await vi.waitFor(() => expect(models(posted).some((m) => m.loaded)).toBe(true), WAIT);
  });
});

describe('the order of activation', () => {
  it('runs a tool that reports a change as soon as its listener is attached', async () => {
    const create = CLAUDE_FACTORY.create;
    vi.spyOn(CLAUDE_FACTORY, 'create').mockImplementation((host) => {
      const tool = create(host);
      const onDidChange = tool.onDidChange.bind(tool);
      tool.onDidChange = (listener) => {
        const attached = onDidChange(listener);
        listener();
        return attached;
      };
      return tool;
    });

    const { posted } = await activated();

    await vi.waitFor(() => expect(models(posted).at(-1)?.records.map((r) => r.sessionId)).toEqual([SESSION]), WAIT);
  });
});

describe('the on/off setting of a tool', () => {
  const ENABLED = 'agentRollcall.claudeCode.enabled';

  it('shows no card and reads nothing while Claude Code is switched off', async () => {
    const create = vi.spyOn(CLAUDE_FACTORY, 'create');

    const { posted, send } = await activated('webshop-01', { settings: { [ENABLED]: false } });
    send({ type: 'ready' });

    expect(create).not.toHaveBeenCalled();
    expect(models(posted).at(-1)).toMatchObject({ records: [], lookedFor: [], loaded: true });
    expect(mock.statusItem?.text).toBe(buildStatus([], getStrings('en')).text);
  });

  it('disposes the tool when it is switched off, and creates a new one when it is switched on', async () => {
    const create = vi.spyOn(CLAUDE_FACTORY, 'create');
    await activated();
    const tool = create.mock.results[0]?.value as Tool;
    const dispose = vi.spyOn(tool, 'dispose');

    changeSetting(ENABLED, false);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);

    changeSetting(ENABLED, true);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it('brings the cards back in their remembered order when the tool is switched on again', async () => {
    const second = '00000000-0000-4000-8000-000000000002';
    // The parent process runs as long as the test does, so the second session counts as running too.
    const { posted } = await activated('webshop-01', {
      more: [{ pid: process.ppid, sessionId: second, name: 'webshop-02', status: 'idle', transcript: [userPrompt('Add a coupon field.', at(3))] }],
      order: [`claude-code:${second}`, `claude-code:${SESSION}`],
    });
    const shown = (): string[] | undefined => models(posted).at(-1)?.records.map((r) => r.sessionId);
    await vi.waitFor(() => expect(shown()).toEqual([second, SESSION]), WAIT);

    changeSetting(ENABLED, false);

    expect(models(posted).at(-1)).toMatchObject({ records: [], lookedFor: [] });

    changeSetting(ENABLED, true);

    await vi.waitFor(() => expect(shown()).toEqual([second, SESSION]), WAIT);
    expect(models(posted).at(-1)?.lookedFor).toEqual(['Claude Code']);
  });
});

describe('the claudeHome setting', () => {
  it('shows the cards of the other home when it changes at runtime', async () => {
    const second = '00000000-0000-4000-8000-000000000002';
    const other = await makeClaudeHome([{
      pid: process.pid, sessionId: second, name: 'webshop-02', status: 'idle', transcript: [userPrompt('Add a coupon field.', at(3))],
    }]);
    onTestFinished(other.cleanup);
    const { posted } = await activated();
    const shown = (): string[] | undefined => models(posted).at(-1)?.records.map((r) => r.sessionId);
    await vi.waitFor(() => expect(shown()).toEqual([SESSION]), WAIT);

    changeSetting('agentRollcall.claudeHome', other.home);

    await vi.waitFor(() => expect(shown()).toEqual([second]), WAIT);
  });
});

describe('sessions of the last run', () => {
  /** No process has this pid, so the session's registry entry counts as left over. */
  const NO_SUCH_PID = 2_147_483_600;
  /** A folder next to the fake sessions' working folder (C:, work, webshop), built without a literal separator. */
  const folder = (name: string): string => ['C:', 'work', name].join(String.fromCharCode(92));
  const closedCard = (posted: unknown[]): HostMessage['model']['records'][number] | undefined =>
    models(posted).at(-1)?.records.find((r) => r.sessionId === SESSION);

  it('come back as closed cards, and one that is dismissed is forgotten', async () => {
    const prune = vi.spyOn(UserStateStore.prototype, 'prune');
    // The window can open the session: a closed record must still not count as a running one.
    const { posted, send, workspace } = await activated('webshop-01', {
      pid: NO_SUCH_PID, remembered: [{ sessionId: SESSION, lastLiveAt: Date.now() - 60_000 }], folders: [folder('webshop')],
    });

    await vi.waitFor(() => expect(closedCard(posted)).toMatchObject({ state: 'closed', lastOutput: 'The cart total is fixed.', canOpen: true }), WAIT);
    expect(workspace.get('closedSessions')).toHaveLength(1);
    // Closed cards alone are no sign that the registry was read: nothing is pruned on their word.
    expect(prune).not.toHaveBeenCalled();

    send({ type: 'dismiss', id: `claude-code:${SESSION}` });

    await vi.waitFor(() => expect(models(posted).at(-1)?.records).toEqual([]), WAIT);
    expect(workspace.get('closedSessions')).toEqual([]);
  });

  it('are remembered while they run: only ids and times are stored', async () => {
    const { workspace } = await activated('webshop-01', { folders: [folder('webshop')] });

    await vi.waitFor(() => expect(workspace.get('closedSessions')).toHaveLength(1), WAIT);

    const [stored] = workspace.get('closedSessions') as Record<string, unknown>[];
    expect(Object.keys(stored ?? {}).sort()).toEqual(['lastLiveAt', 'sessionId', 'startedAt']);
    expect(stored?.sessionId).toBe(SESSION);
  });

  it('does not remember a session this window cannot open', async () => {
    const { posted, workspace } = await activated('webshop-01', { folders: [folder('other')] });

    await vi.waitFor(() => expect(models(posted).at(-1)?.others?.count).toBe(1), WAIT);
    expect(models(posted).at(-1)?.records).toEqual([]);
    expect(workspace.get('closedSessions') ?? []).toEqual([]);
  });
});

describe('sessions of other windows', () => {
  const windowsPath = (...parts: string[]): string => ['C:', ...parts].join(String.fromCharCode(92));
  const ELSEWHERE = '00000000-0000-4000-8000-000000000002';
  /** The registry has one file per process, so the second session is held by another live one. */
  const other: FakeSession = {
    pid: process.ppid, sessionId: ELSEWHERE, name: 'api-01', status: 'idle', cwd: windowsPath('work', 'api'),
    transcript: [userPrompt('Add the endpoint.', at(1)), assistantText('m1', 'It is added.', at(2))],
  };
  const twoWindows = (options: { order?: string[]; settings?: Record<string, unknown> } = {}) =>
    activated('webshop-01', { folders: [windowsPath('work', 'webshop')], more: [other], order: [], ...options });
  const last = (posted: unknown[]): HostMessage['model'] | undefined => models(posted).at(-1);
  const listed = (posted: unknown[]): string[] => (last(posted)?.records.map((r) => r.sessionId) ?? []).sort();
  const settled = async (posted: unknown[]): Promise<void> => {
    await vi.waitFor(() => expect(last(posted)).toMatchObject({ loaded: true, others: { count: 1, needsYou: 1 } }), WAIT);
    await vi.waitFor(() => expect(last(posted)?.records.some((r) => r.loading === true)).toBe(false), WAIT);
  };

  it('are counted, not listed', async () => {
    const { posted } = await twoWindows();

    await settled(posted);

    expect(listed(posted)).toEqual([SESSION]);
    expect(last(posted)?.others).toEqual({ count: 1, needsYou: 1, shown: false });
    expect(mock.statusItem?.text).toContain(': 1');
  });

  it('are listed on request, and stay out of the badge and the status bar', async () => {
    const { posted, send, view } = await twoWindows();
    await settled(posted);
    const status = mock.statusItem?.text;

    send({ type: 'showOthers', value: true });

    await vi.waitFor(() => expect(listed(posted)).toEqual([SESSION, ELSEWHERE]), WAIT);
    expect(last(posted)?.others).toMatchObject({
      count: 1, needsYou: 1, shown: true, groups: [{ folder: expect.stringMatching(/api$/), ids: [`claude-code:${ELSEWHERE}`] }],
    });
    expect(mock.statusItem?.text).toBe(status);
    expect(view.badge).toMatchObject({ value: 1 });

    send({ type: 'showOthers', value: false });

    await vi.waitFor(() => expect(listed(posted)).toEqual([SESSION]), WAIT);
  });

  it('are listed with this window\'s when the setting says so, without a reload', async () => {
    const { posted, send } = await twoWindows();
    await settled(posted);
    send({ type: 'showOthers', value: true });

    changeSetting('agentRollcall.sessionsFrom', 'allWindows');

    await vi.waitFor(() => expect(last(posted)?.others).toBeUndefined(), WAIT);
    expect(listed(posted)).toEqual([SESSION, ELSEWHERE]);
    expect(mock.statusItem?.text).toContain(': 2');

    changeSetting('agentRollcall.sessionsFrom', 'thisWindow');

    await vi.waitFor(() => expect(last(posted)?.others?.shown).toBe(false), WAIT);
    expect(listed(posted)).toEqual([SESSION]);
  });

  it('do not take a session that moves to a worktree outside the folder while it runs', async () => {
    const { posted, home } = await twoWindows();
    await settled(posted);
    const file = join(home, 'sessions', `${process.pid}.json`);
    const entry = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const before = models(posted).length;

    await writeFile(file, JSON.stringify({ ...entry, cwd: windowsPath('work', 'webshop-fix') }), 'utf8');

    await vi.waitFor(() => expect(last(posted)?.records[0]?.cwd).toBe(windowsPath('work', 'webshop-fix')), WAIT);
    for (const model of models(posted).slice(before)) expect(model.records.map((r) => r.sessionId)).toEqual([SESSION]);
  });

  it('keep their place in the card order through a drag', async () => {
    const setOrder = vi.spyOn(UserStateStore.prototype, 'setOrder');
    const id = (sessionId: string): string => `claude-code:${sessionId}`;
    const { posted, send } = await twoWindows({ order: [id(ELSEWHERE), id(SESSION)] });
    await settled(posted);

    send({ type: 'reorder', ids: [id(SESSION)] });

    await vi.waitFor(() => expect(setOrder).toHaveBeenCalledWith([id(ELSEWHERE), id(SESSION)]), WAIT);
  });
});

describe('going to another window', () => {
  const windowsPath = (...parts: string[]): string => ['C:', ...parts].join(String.fromCharCode(92));
  const HERE = windowsPath('work', 'webshop');
  const THERE = windowsPath('work', 'api');
  const ELSEWHERE = '00000000-0000-4000-8000-000000000002';
  const other: FakeSession = {
    pid: process.ppid, sessionId: ELSEWHERE, name: 'api-01', status: 'idle', cwd: THERE,
    transcript: [userPrompt('Add the endpoint.', at(1)), assistantText('m1', 'It is added.', at(2))],
  };
  const last = (posted: unknown[]): HostMessage['model'] | undefined => models(posted).at(-1);
  const elsewhere = (posted: unknown[]) => last(posted)?.records.find((r) => r.sessionId === ELSEWHERE);
  const opened = () => mock.executed.filter((e) => e.command === 'vscode.openFolder');
  /** Every value the extension gave the context key the key bindings go by, in order. */
  const shownContext = (): unknown[] => mock.executed
    .filter((e) => e.command === 'setContext' && e.args[0] === 'agentRollcall.windowTabs.shown').map((e) => e.args[1]);

  /** This window on the webshop folder with the other window's session listed; `registered` says whether that window is open. */
  async function twoWindows(registered: boolean, settings: Record<string, unknown> = {}) {
    const made = await activated('webshop-01', { folders: [HERE], more: [other], order: [], settings });
    await vi.waitFor(() => expect(last(made.posted)).toMatchObject({ loaded: true, others: { count: 1 } }), WAIT);
    const api = new WindowRegistry(join(made.storage, 'windows'), { refreshMs: 0 });
    onTestFinished(() => api.dispose());
    const requests: string[] = [];
    api.onDidRequest((id) => requests.push(id));
    if (registered) await api.start({ target: THERE, folders: [THERE], name: 'api' });
    made.send({ type: 'showOthers', value: true });
    await vi.waitFor(() => expect(elsewhere(made.posted)).toBeDefined(), WAIT);
    return { ...made, api, requests };
  }

  it('says on a card of a window that is open that it goes to its window, and on its heading too', async () => {
    const { posted } = await twoWindows(true);

    await vi.waitFor(() => expect(elsewhere(posted)).toMatchObject({ canOpen: true, openLabel: 'Go to its window' }), WAIT);
    expect(last(posted)?.others?.groups).toMatchObject([{ reachable: true }]);
  });

  it('leaves a request for that window and brings it to the front, in a window of its own', async () => {
    const { posted, send, api, requests } = await twoWindows(true);
    await vi.waitFor(() => expect(elsewhere(posted)?.canOpen).toBe(true), WAIT);

    send({ type: 'open', id: `claude-code:${ELSEWHERE}` });

    await vi.waitFor(() => expect(opened()).toHaveLength(1), WAIT);
    expect(opened()[0]!.args).toEqual([vscode.Uri.file(THERE), { forceNewWindow: true }]);
    await api.refresh();
    expect(requests).toEqual([`claude-code:${ELSEWHERE}`]);
    expect(mock.infos).toEqual([]);
  });

  it('says why it cannot open the session, as before, when no open window has its folder', async () => {
    const { posted, send } = await twoWindows(false);
    expect(elsewhere(posted)).toMatchObject({ canOpen: false });
    expect(last(posted)?.others?.groups?.[0]).not.toHaveProperty('reachable');

    send({ type: 'open', id: `claude-code:${ELSEWHERE}` });

    await vi.waitFor(() => expect(mock.infos).toEqual(['This session belongs to another VS Code window.']), WAIT);
    expect(opened()).toEqual([]);
  });

  it('opens the session another window asked for, through its tool and without switching', async () => {
    const { api } = await twoWindows(true);

    await api.request(comparable(HERE, process.platform), `claude-code:${SESSION}`);

    await vi.waitFor(() => expect(mock.executed.some((e) => e.command === 'claude-vscode.editor.open' && e.args[0] === SESSION)).toBe(true), WAIT);
    expect(opened()).toEqual([]);
  });

  it('drops a request for a session it does not hold or cannot open', async () => {
    const { api } = await twoWindows(true);

    await api.request(comparable(HERE, process.platform), 'claude-code:no-such-session');
    await api.request(comparable(HERE, process.platform), `claude-code:${ELSEWHERE}`);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(mock.executed.filter((e) => e.command === 'claude-vscode.editor.open')).toEqual([]);
    expect(opened()).toEqual([]);
    expect(mock.infos).toEqual([]);
  });

  it('goes to the window of a heading', async () => {
    const { posted, send } = await twoWindows(true);
    await vi.waitFor(() => expect(last(posted)?.others?.groups?.[0]?.reachable).toBe(true), WAIT);

    send({ type: 'switchWindow', key: last(posted)!.others!.groups![0]!.key });

    await vi.waitFor(() => expect(opened()).toHaveLength(1), WAIT);
    expect(opened()[0]!.args).toEqual([vscode.Uri.file(THERE), { forceNewWindow: true }]);
  });

  it('goes nowhere for a heading whose folder no open window has', async () => {
    const { send } = await twoWindows(true);

    send({ type: 'switchWindow', key: comparable(windowsPath('work', 'docs'), process.platform) });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(opened()).toEqual([]);
  });

  it('shows the open windows as tabs, this one marked and the other with its waiting sessions', async () => {
    await twoWindows(true);

    await vi.waitFor(() => expect(mock.tabItems.map((t) => t.text)).toEqual(['$(circle-filled) webshop', '$(circle-outline) api 1']), WAIT);
    expect(mock.tabItems[0]!.command).toBeUndefined();
    expect(mock.tabItems[1]!.command).toMatchObject({ command: 'agentRollcall.switchWindow', arguments: [comparable(THERE, process.platform)] });
  });

  it('shows no tab while this is the only window', async () => {
    await twoWindows(false);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mock.tabItems).toEqual([]);
    expect(shownContext()).not.toContain(true);
  });

  it('tells VS Code while tabs are shown, so the keys are taken only then', async () => {
    await twoWindows(true);
    await vi.waitFor(() => expect(shownContext().at(-1)).toBe(true), WAIT);

    changeSetting('agentRollcall.windowTabs.enabled', false);

    expect(shownContext().at(-1)).toBe(false);
  });

  it('goes to a window by its tab, its number and next or previous, and nowhere for this window\'s own', async () => {
    await twoWindows(true);
    await vi.waitFor(() => expect(mock.tabItems).toHaveLength(2), WAIT);
    const run = async (command: string, ...args: unknown[]): Promise<number> => {
      mock.executed = [];
      await mock.commands.get(command)?.(...args);
      return opened().length;
    };

    expect(await run('agentRollcall.switchWindow', comparable(THERE, process.platform))).toBe(1);
    expect(opened()[0]!.args).toEqual([vscode.Uri.file(THERE), { forceNewWindow: true }]);
    expect(await run('agentRollcall.switchWindowAt', 2)).toBe(1);
    expect(await run('agentRollcall.nextWindow')).toBe(1);
    expect(await run('agentRollcall.previousWindow')).toBe(1);
    expect(await run('agentRollcall.switchWindowAt', 1)).toBe(0);
    expect(await run('agentRollcall.switchWindowAt', 3)).toBe(0);
    expect(await run('agentRollcall.switchWindowAt', 'two')).toBe(0);
    expect(await run('agentRollcall.switchWindow', comparable(HERE, process.platform))).toBe(0);
    expect(await run('agentRollcall.switchWindow', 'c:/work/unknown')).toBe(0);
  });

  it('has no tabs and no keys while the setting is off, and a card still goes to its window', async () => {
    const { posted, send } = await twoWindows(true, { 'agentRollcall.windowTabs.enabled': false });
    await vi.waitFor(() => expect(elsewhere(posted)?.canOpen).toBe(true), WAIT);

    expect(mock.tabItems).toEqual([]);
    await mock.commands.get('agentRollcall.nextWindow')?.();
    await mock.commands.get('agentRollcall.switchWindowAt')?.(2);
    expect(opened()).toEqual([]);

    send({ type: 'open', id: `claude-code:${ELSEWHERE}` });
    await vi.waitFor(() => expect(opened()).toHaveLength(1), WAIT);
  });

  it('takes the tabs away and brings them back as the setting changes, without a reload', async () => {
    await twoWindows(true);
    await vi.waitFor(() => expect(mock.tabItems).toHaveLength(2), WAIT);

    changeSetting('agentRollcall.windowTabs.enabled', false);
    expect(mock.tabItems).toEqual([]);

    changeSetting('agentRollcall.windowTabs.enabled', true);
    expect(mock.tabItems).toHaveLength(2);
  });

  it('says so when the window could not be brought to the front', async () => {
    const { posted, send } = await twoWindows(true);
    await vi.waitFor(() => expect(elsewhere(posted)?.canOpen).toBe(true), WAIT);
    mock.onExecute = (command) => { if (command === 'vscode.openFolder') throw new Error('no'); };

    send({ type: 'open', id: `claude-code:${ELSEWHERE}` });

    await vi.waitFor(() => expect(mock.warnings).toEqual(['That window could not be brought to the front.']), WAIT);
  });
});

describe('a file shape the build does not know', () => {
  it('is said once in the view and once in the output channel, naming the tool and its version, never the text', async () => {
    const odd = 'A note this build has never seen, quoting a secret: hunter2.';
    const { posted, send } = await activated(null, { more: [{
      pid: process.pid, sessionId: SESSION, name: 'webshop-01', status: 'idle',
      transcript: [userPrompt('Review it.', at(1)), agentStopped(SESSION, 'a1d8d6344d02156d1', odd, at(2)), assistantText('m1', 'Reviewed.', at(3))],
    }] });
    await vi.waitFor(() => expect(models(posted).at(-1)?.notices).toHaveLength(1), WAIT);

    expect(models(posted).at(-1)?.notices).toEqual([fill(getStrings('en')['notice.format'], 'Claude Code 2.1.322')]);
    expect(mock.logLines).toHaveLength(1);
    expect(mock.logLines[0]).toContain('Claude Code 2.1.322');
    expect(mock.logLines[0]).toContain('agent-note');
    expect(mock.logLines.join()).not.toContain('hunter2');

    send({ type: 'ready' });
    await mock.commands.get('agentRollcall.refresh')?.();
    expect(mock.logLines).toHaveLength(1);
  });
});

describe('the dismiss message', () => {
  it('does nothing for a session that runs', async () => {
    const { posted, send, workspace } = await activated('webshop-01', { folders: [['C:', 'work', 'webshop'].join(String.fromCharCode(92))] });
    await vi.waitFor(() => expect(workspace.get('closedSessions')).toHaveLength(1), WAIT);

    send({ type: 'dismiss', id: `claude-code:${SESSION}` });
    send({ type: 'ready' });

    await vi.waitFor(() => expect(models(posted).at(-1)?.records).toHaveLength(1), WAIT);
    expect(workspace.get('closedSessions')).toHaveLength(1);
  });

  it('stops waiting on a background command: the session goes idle', async () => {
    const { posted, send } = await activated(null, { more: [{
      pid: process.pid, sessionId: SESSION, name: 'webshop-01', status: 'idle', startedAt: at(0), transcript: [
        userPrompt('Serve the shop.', at(1)),
        assistantToolUse('m1', 't1', 'Bash', { command: 'npm start', description: 'Serve the shop', run_in_background: true }, at(2)),
        backgroundStarted('t1', at(3)),
        assistantText('m2', 'It runs.', at(4)),
      ],
    }] });
    const state = (): string | undefined => models(posted).at(-1)?.records[0]?.state;
    await vi.waitFor(() => expect(state()).toBe('waitingOnBackground'), WAIT);

    send({ type: 'dismiss', id: `claude-code:${SESSION}` });

    await vi.waitFor(() => expect(state()).toBe('idle'), WAIT);
  });

  it('sets a seen, unanswered question aside: the session goes idle', async () => {
    // The question is older than the first run's baseline, so it counts as seen.
    const { posted, send } = await activated('webshop-01', { lastText: 'Shall I also update the docs?' });
    const state = (): string | undefined => models(posted).at(-1)?.records[0]?.state;
    await vi.waitFor(() => expect(state()).toBe('unanswered'), WAIT);

    send({ type: 'dismiss', id: `claude-code:${SESSION}` });

    await vi.waitFor(() => expect(state()).toBe('idle'), WAIT);
  });
});

describe('the view mode button', () => {
  const MODE = 'agentRollcall.viewMode';
  const press = async (command: string): Promise<void> => { await mock.commands.get(command)?.(); };
  const context = (): unknown[] => mock.executed
    .filter((e) => e.command === 'setContext' && e.args[0] === MODE).map((e) => e.args[1]);

  // Auto shows cards wherever they fit, so a stop at Cards would be a press that changes nothing.
  it('switches between Auto and Rows at every press', async () => {
    await activated();

    await press('agentRollcall.toggleViewMode.fromAuto');
    expect(mock.settings[MODE]).toBe('rows');
    await press('agentRollcall.toggleViewMode.fromRows');
    expect(mock.settings[MODE]).toBe('auto');
    await press('agentRollcall.toggleViewMode.fromAuto');
    expect(mock.settings[MODE]).toBe('rows');
  });

  it('leaves Cards, chosen from the list or in the settings, for Rows', async () => {
    await activated('webshop-01', { settings: { [MODE]: 'cards' } });

    await press('agentRollcall.toggleViewMode.fromCards');

    expect(mock.settings[MODE]).toBe('rows');
  });

  it('goes by the setting, not by the button that was pressed', async () => {
    await activated('webshop-01', { settings: { [MODE]: 'rows' } });

    await press('agentRollcall.toggleViewMode.fromAuto');

    expect(mock.settings[MODE]).toBe('auto');
  });

  it('counts an unknown setting as Auto', async () => {
    await activated('webshop-01', { settings: { [MODE]: 'grid' } });

    await press('agentRollcall.toggleViewMode.fromAuto');

    expect(mock.settings[MODE]).toBe('rows');
  });

  it('tells VS Code the view mode at start and at every change, so the right button shows', async () => {
    await activated('webshop-01', { settings: { [MODE]: 'cards' } });
    expect(context()).toEqual(['cards']);

    await press('agentRollcall.toggleViewMode.fromCards');
    expect(context()).toEqual(['cards', 'rows']);

    changeSetting(MODE, 'grid');
    expect(context()).toEqual(['cards', 'rows', 'auto']);
  });

  it('shows the layout of the new mode in the panel', async () => {
    const { posted } = await activated();

    await press('agentRollcall.toggleViewMode.fromAuto');

    await vi.waitFor(() => expect(models(posted).at(-1)?.viewMode).toBe('rows'), WAIT);
  });
});
