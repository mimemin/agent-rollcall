// The format check script runs against synthetic homes only; never the real ones.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { hasSqlite, makeAgentHostDb } from '../helpers/agentHostDb';
import { permissionDone, sessionStart, toJsonl, userMessage } from '../helpers/copilotLines';
import { AGENT_STILL_WORKING_NOTE, agentStopped, assistantText, makeClaudeHome, userPrompt } from '../helpers/claudeHome';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'check-formats.mjs');
const SESSION = '00000000-0000-4000-8000-00000000c0de';
const at = (s: number): number => Date.UTC(2026, 10, 18, 9, 0, 0) + s * 1000;
const run = promisify(execFile);

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-formats-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function claudeHome(transcript: object[]): Promise<string> {
  const made = await makeClaudeHome([{ pid: process.pid, sessionId: SESSION, name: 'webshop-01', status: 'idle', transcript }]);
  onTestFinished(made.cleanup);
  return made.home;
}

/** Runs the script; the exit code is 0 unless it set another. */
async function check(claude: string, codex: string, copilot?: string, agentHostDb?: string): Promise<{ code: number; out: string }> {
  const copilotHome = copilot ?? await tempDir();
  const args = [SCRIPT, '--claude', claude, '--codex', codex, '--copilot', copilotHome, ...(agentHostDb === undefined ? [] : ['--agent-host-db', agentHostDb])];
  try {
    const { stdout } = await run(process.execPath, args, { timeout: 60_000 });
    return { code: 0, out: stdout };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string };
    return { code: failed.code ?? 1, out: failed.stdout ?? '' };
  }
}

describe('scripts/check-formats.mjs', () => {
  it('passes a home whose files have the shapes this build reads, and names what it does not read', async () => {
    const claude = await claudeHome([
      userPrompt('Review it.', at(1)), agentStopped(SESSION, 'a1d8d6344d02156d1', AGENT_STILL_WORKING_NOTE, at(2)),
      { type: 'frame-link', sessionId: SESSION }, assistantText('m1', 'Reviewed.', at(3)),
    ]);
    const codex = await tempDir();

    const { code, out } = await check(claude, codex);

    expect(code).toBe(0);
    expect(out).toContain('Claude Code');
    expect(out).toContain('entry types not read: frame-link');
    expect(out).toContain('versions seen: 2.1.322');
    expect(out).toMatch(/shapes not known: none[\s\S]*shapes not known: none/);
    expect(out).toContain('Result: every shape');
  }, 60_000);

  it('fails on a shape a state depends on, naming the kind and not the text', async () => {
    const claude = await claudeHome([
      userPrompt('Review it.', at(1)), agentStopped(SESSION, 'a1d8d6344d02156d1', 'A note never seen, with a secret: hunter2.', at(2)),
    ]);
    const codex = await tempDir();
    await mkdir(join(codex, 'sessions', '2026', '11', '18'), { recursive: true });
    const odd = (n: number): string => JSON.stringify({ timestamp: new Date(at(n)).toISOString(), type: 'thread_event', payload: { n } });
    await writeFile(join(codex, 'sessions', '2026', '11', '18', `rollout-2026-11-18T09-00-00-${SESSION}.jsonl`), [odd(1), odd(2), odd(3)].join('\n') + '\n');

    const { code, out } = await check(claude, codex);

    expect(code).toBe(1);
    expect(out).toContain('shapes not known: agent-note 1');
    expect(out).toContain('shapes not known: no-known-lines 1');
    expect(out).toContain('line types not read: thread_event');
    expect(out).not.toContain('hunter2');
    expect(out).toContain('Result: Claude Code and Codex wrote a shape this build does not know');
  }, 60_000);

  it('says when a folder is missing and still passes', async () => {
    const missing = join(await tempDir(), 'no-such-folder');

    const { code, out } = await check(missing, missing);

    expect(code).toBe(0);
    expect(out).toContain('folder not found');
  }, 60_000);

  it('reports a Copilot shape the states rest on, and no message or path', async () => {
    const claude = await claudeHome([userPrompt('Review it.', at(1)), assistantText('m1', 'Reviewed.', at(3))]);
    const codex = await tempDir();
    const copilot = await tempDir();
    const folder = join(copilot, 'session-state', SESSION);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'workspace.yaml'), 'client_name: some-other-client\nname: Secret title\n');
    await writeFile(join(folder, 'events.jsonl'), toJsonl([sessionStart(), userMessage(1, 'Secret message'), permissionDone(2, 'r1', 'new-kind'), { type: 'brand.new', data: {} }]));

    const { code, out } = await check(claude, codex, copilot);

    expect(code).toBe(1);
    expect(out).toContain('permission-result 1');
    expect(out).not.toContain('client-name');
    expect(out).toContain('some-other-client 1');
    expect(out).toContain('event types not read: brand.new');
    expect(out).toContain('versions seen: 1.0.114');
    expect(out).not.toContain('Secret');
    expect(out).not.toContain(SESSION);
  });

  it.skipIf(!hasSqlite)('counts the Chat view sessions VS Code\'s own record names and titles, and fails on a record of another shape', async () => {
    const claude = await claudeHome([userPrompt('Review it.', at(1)), assistantText('m1', 'Reviewed.', at(3))]);
    const codex = await tempDir();
    const copilot = await tempDir();
    const folder = join(copilot, 'session-state', SESSION);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'workspace.yaml'), 'client_name: vscode-agent-host\nname: Secret title\n');
    await writeFile(join(folder, 'events.jsonl'), toJsonl([sessionStart(), userMessage(1, 'Secret message')]));
    const known = makeAgentHostDb([{ owner: 'copilotcli:/host-session-1', providerData: JSON.stringify({ sdkSessionId: SESSION }), title: 'Secret host title' }]);
    const other = join(await tempDir(), 'agent-host.db');
    await writeFile(other, 'not a database of the shape this build reads');

    const unchecked = await check(claude, codex, copilot);
    const named = await check(claude, codex, copilot, known.database);
    const changed = await check(claude, codex, copilot, other);

    expect(unchecked.out).toContain('own record: not checked');
    expect(named.code).toBe(0);
    expect(named.out).toContain('own record: 1 of 1 named, 1 with a title');
    expect(changed.code).toBe(1);
    expect(changed.out).toContain('agent-host-record 1');
    expect(named.out + changed.out).not.toContain('Secret');
    expect(named.out + changed.out).not.toContain('host-session-1');
  }, 120_000);
});
