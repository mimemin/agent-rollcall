// Activation against a stand-in `vscode` module and a synthetic Claude home; never the real one.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import pkg from '../../package.json';
import { activate } from '../../src/extension';
import { TranscriptReader, type TranscriptSummary } from '../../src/sources/claude/transcript';
import type { HostMessage } from '../../src/webview/protocol';
import { assistantText, makeClaudeHome, userPrompt } from '../helpers/claudeHome';
import { fakeWebviewView, mock, resetMock, vscode } from '../helpers/vscodeMock';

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
async function activated(name: string | null = 'webshop-01'): Promise<{ posted: unknown[]; send(message: unknown): void }> {
  const made = await makeClaudeHome(name === null ? [] : [{
    pid: process.pid, sessionId: SESSION, name, status: 'idle',
    transcript: [userPrompt('Fix the cart total.', at(1)), assistantText('m1', 'The cart total is fixed.', at(2))],
  }]);
  onTestFinished(made.cleanup);
  const storage = await mkdtemp(join(tmpdir(), 'rollcall-storage-'));
  onTestFinished(() => rm(storage, { recursive: true, force: true }));
  resetMock({ 'agentRollcall.claudeHome': made.home, 'agentRollcall.previewDelayMs': 350 });

  const context = {
    subscriptions: [] as { dispose(): void }[],
    globalStorageUri: vscode.Uri.file(storage),
    extensionUri: vscode.Uri.file(join(storage, 'extension')),
  };
  onTestFinished(() => { for (const d of context.subscriptions) d.dispose(); });
  await activate(context as never);

  const { view, posted, send } = fakeWebviewView();
  mock.providers.get('agentRollcall.sessions')?.resolveWebviewView(view);
  return { posted, send };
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
