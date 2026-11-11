import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aiTitle, assistantText, assistantToolUse, makeClaudeHome, toolResult, userPrompt } from '../helpers/claudeHome';

describe('makeClaudeHome', () => {
  it('writes a registry file, a transcript and subagent files in the real layout', async () => {
    const { home, cleanup } = await makeClaudeHome([{
      pid: 4242, sessionId: 's-1', name: 'webshop-01', cwd: 'C:\\work\\webshop', status: 'busy',
      transcript: [aiTitle('s-1', 'Order form validation'), assistantText('m1', 'Hello', 1_000)],
      subagents: [
        { id: 'a1', finished: false, background: true, entries: [] },
        { id: 'a2', finished: true, background: false, entries: [] },
      ],
    }]);
    expect(JSON.parse(await readFile(join(home, 'sessions', '4242.json'), 'utf8'))).toMatchObject({ sessionId: 's-1', name: 'webshop-01', status: 'busy', kind: 'interactive' });
    expect((await readFile(join(home, 'projects', 'C--work-webshop', 's-1.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
    const subagents = join(home, 'projects', 'C--work-webshop', 's-1', 'subagents');
    const running = JSON.parse(await readFile(join(subagents, 'agent-a1.meta.json'), 'utf8'));
    expect(running).toMatchObject({ requestShape: 'background' });
    expect(running).not.toHaveProperty('finished');
    expect(JSON.parse(await readFile(join(subagents, 'agent-a2.meta.json'), 'utf8'))).toEqual({ finished: true, requestShape: 'foreground' });
    await cleanup();
  });

  it('writes no transcript file for transcript: null and derives the project folder from cwd', async () => {
    const { home, cleanup } = await makeClaudeHome([
      { pid: 1, sessionId: 's-none', transcript: null },
      { pid: 2, sessionId: 's-api', cwd: 'C:\\work\\webshop.api' },
    ]);
    await expect(readFile(join(home, 'projects', 'C--work-webshop', 's-none.jsonl'), 'utf8')).rejects.toThrow();
    expect(await readFile(join(home, 'projects', 'C--work-webshop-api', 's-api.jsonl'), 'utf8')).toBe('');
    await cleanup();
    await expect(readFile(join(home, 'sessions', '1.json'), 'utf8')).rejects.toThrow();
  });

  it('shapes assistant entries like the real ones, one content block each', () => {
    const text = assistantText('m1', 'Done', Date.UTC(2026, 10, 11, 9, 5), { usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } });
    const tool = assistantToolUse('m1', 'tu-1', 'Bash', { command: 'npm test' }, Date.UTC(2026, 10, 11, 9, 5));
    expect(text).toMatchObject({
      type: 'assistant', effort: 'high', gitBranch: 'main', cwd: 'C:\\work\\webshop', timestamp: '2026-11-11T09:05:00.000Z',
      message: {
        id: 'm1', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }],
        usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
      },
    });
    expect(tool).toMatchObject({ message: { id: 'm1', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'npm test' } }] } });
    expect(userPrompt('Hi', 0)).toMatchObject({ type: 'user', message: { role: 'user', content: 'Hi' } });
    expect(toolResult('tu-1', 0)).toMatchObject({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1' }] } });
  });
});
