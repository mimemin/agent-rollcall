// Invented Codex rollout lines, shaped like the ones docs/design/codex-internals.md describes.
// The project is the made-up `webshop`; no line was copied from a real session.

export const THREAD = '01a1ea66-0000-7000-8000-000000000001';
export const CWD = '/Users/dev/webshop';

const at = (second: number): string => new Date(Date.UTC(2026, 10, 17, 9, 0, second)).toISOString();
export const ms = (second: number): number => Date.UTC(2026, 10, 17, 9, 0, second);

const line = (second: number, type: string, payload: Record<string, unknown>) => ({ timestamp: at(second), type, payload });

export const meta = (originator = 'codex-tui', second = 0, thread = THREAD) => line(second, 'session_meta', {
  id: thread, session_id: thread, timestamp: at(second), cwd: CWD, originator, source: 'vscode', cli_version: '0.169.0',
  git: { commit_hash: 'abc123', branch: 'cart-fix' }, base_instructions: { text: 'You are Codex…' },
});

/**
 * The first line of a thread Codex started itself under `parent`, in the extension: an agent the parent's model
 * started, or the review of a command the parent asked to run (`guardian`).
 */
export const childMeta = (thread: string, parent: string, kind: 'agent' | 'guardian' = 'agent', second = 0) => {
  const first = meta('codex_vscode', second, thread);
  const own = kind === 'agent'
    ? {
        forked_from_id: parent, thread_source: 'subagent', agent_nickname: 'Ada', agent_path: '/root/price_checks', multi_agent_version: 'v2',
        source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_path: '/root/price_checks', agent_nickname: 'Ada', agent_role: null } } },
      }
    : { thread_source: 'guardian_review', multi_agent_version: 'disabled', source: { subagent: { other: 'guardian' } } };
  return { ...first, payload: { ...first.payload, parent_thread_id: parent, ...own } };
};

export const turnContext =(second: number, effort: string | null = 'medium') =>
  line(second, 'turn_context', { turn_id: `t${second}`, cwd: CWD, model: 'gpt-6-luna', effort, approval_policy: 'on-request' });

export const taskStarted = (second: number) => line(second, 'event_msg', { type: 'task_started', turn_id: `t${second}`, started_at: second });
export const taskComplete = (second: number, last: string | null) =>
  line(second, 'event_msg', { type: 'task_complete', turn_id: 't', last_agent_message: last, completed_at: second });
export const turnAborted = (second: number) =>
  line(second, 'event_msg', { type: 'turn_aborted', turn_id: 't', reason: 'interrupted', completed_at: second });

export const environment = (second: number) => line(second, 'response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${CWD}</cwd>` }],
  internal_chat_message_metadata_passthrough: { content_item_kinds: ['environments.environment_context'] },
});
export const userText = (second: number, text: string) => line(second, 'response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text }],
  internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] },
});
export const agentText = (second: number, text: string, phase = 'final_answer') => line(second, 'response_item', {
  type: 'message', status: 'completed', role: 'assistant', phase, content: [{ type: 'output_text', text, annotations: [] }],
});

export const execCall = (second: number, callId: string, cmd: string, escalated = false) => line(second, 'response_item', {
  type: 'custom_tool_call', status: 'completed', call_id: callId, name: 'exec',
  input: `const r = await tools.exec_command({cmd:${JSON.stringify(cmd)},workdir:"${CWD}",max_output_tokens:2000${
    escalated ? ',sandbox_permissions:"require_escalated",justification:"May I download the price list?"' : ''}});\ntext(r.output);`,
});
export const patchCall = (second: number, callId: string) => line(second, 'response_item', {
  type: 'custom_tool_call', status: 'completed', call_id: callId, name: 'exec',
  input: 'const patch = "*** Begin Patch\\n*** Update File: cart.ts\\n*** End Patch";\nawait tools.apply_patch(patch);',
});
export const callOutput = (second: number, callId: string) => line(second, 'response_item', {
  type: 'custom_tool_call_output', call_id: callId, output: [{ type: 'input_text', text: 'Script completed' }],
});
export const planCall = (second: number, plan: { step: string; status: string }[]) => line(second, 'response_item', {
  type: 'function_call', name: 'update_plan', call_id: `plan${second}`, arguments: JSON.stringify({ plan }),
});

export const tokenCount = (second: number, input: number, cached: number, output: number, lastInput = input) => line(second, 'event_msg', {
  type: 'token_count',
  info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output },
    last_token_usage: { input_tokens: lastInput, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 1, total_tokens: lastInput + 1 },
    model_context_window: 258400,
  },
  rate_limits: { limit_id: 'codex' },
});

/** One finished turn of a terminal session: the question, a command, the answer. */
export const finishedTurn = (answer = 'The cart total now includes tax. Shall I add a test?'): object[] => [
  meta(), taskStarted(1), environment(1), turnContext(1), userText(1, 'Fix the cart total\nIt ignores tax.'),
  agentText(2, 'Reading cart.ts.', 'commentary'), execCall(3, 'c1', 'cat cart.ts'), callOutput(4, 'c1'),
  tokenCount(4, 1000, 800, 50), agentText(5, answer), tokenCount(5, 2100, 1600, 90, 1100), taskComplete(5, answer),
];

export const toJsonl = (lines: object[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join('');
