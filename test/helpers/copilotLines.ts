// Invented Copilot `events.jsonl` lines, shaped like the ones docs/design/copilot-internals.md describes.
// The project is the made-up `webshop`; no line was copied from a real session.

export const SESSION = '0a1b2c3d-0000-4000-8000-000000000001';
export const CWD = '/Users/dev/webshop';

const at = (second: number): string => new Date(Date.UTC(2026, 10, 18, 9, 0, second)).toISOString();
export const ms = (second: number): number => Date.UTC(2026, 10, 18, 9, 0, second);

type Data = Record<string, unknown>;
const line = (second: number, type: string, data: Data, extra: Data = {}) => ({ type, data, id: `e${second}`, timestamp: at(second), parentId: null, ...extra });

export const sessionStart = (second = 0) => line(second, 'session.start', {
  sessionId: SESSION, startTime: at(second), producer: 'copilot-agent', copilotVersion: '1.0.114', version: 1,
  selectedModel: 'gpt-6-luna', reasoningEffort: 'medium', alreadyInUse: false,
  context: { cwd: CWD, branch: 'cart-fix' },
});
export const userMessage = (second: number, content: string, extra: Data = {}) => line(second, 'user.message', { content, turnId: '0', ...extra });
export const turnStart = (second: number, extra: Data = {}) => line(second, 'assistant.turn_start', { turnId: '0', ...extra });
export const turnEnd = (second: number, extra: Data = {}) => line(second, 'assistant.turn_end', { turnId: '0', ...extra });
export const message = (second: number, content: string, tools = 0, extra: Data = {}) => line(second, 'assistant.message', {
  content, model: 'gpt-6-luna', turnId: '0', toolRequests: Array.from({ length: tools }, () => ({ name: 'bash' })), ...extra,
});
export const toolStart = (second: number, toolCallId: string, toolName = 'bash', args: Data = { command: 'npm test', description: 'Run the tests' }, extra: Data = {}) =>
  line(second, 'tool.execution_start', { toolCallId, toolName, arguments: args, turnId: '0', ...extra });
export const toolDone = (second: number, toolCallId: string, success = true) => line(second, 'tool.execution_complete', { toolCallId, success });
export const permissionAsked = (second: number, requestId: string, command = 'rm cart.tmp', extra: Data = {}) => line(second, 'permission.requested', {
  requestId, permissionMode: 'manual', permissionRequest: { kind: 'shell', fullCommandText: command, toolCallId: 'c1' },
}, extra);
export const permissionDone = (second: number, requestId: string, kind = 'approved') =>
  line(second, 'permission.completed', { requestId, toolCallId: 'c1', result: { kind } });
export const usage = (second: number, inputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, outputTokens: number) =>
  line(second, 'session.usage_record', { usage: { model: 'gpt-6-luna', inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } });
export const abort = (second: number) => line(second, 'abort', { reason: 'user_initiated' });
export const shutdown = (second: number) => line(second, 'session.shutdown', { shutdownType: 'routine' });
export const modelChange = (second: number, newModel: string, reasoningEffort: string | null, extra: Data = {}) =>
  line(second, 'session.model_change', { newModel, reasoningEffort }, extra);

/** A session whose one turn ran a tool and ended with a question. */
export const finishedTurn = (): object[] => [
  sessionStart(), userMessage(1, 'Fix the cart total'), turnStart(1), message(2, 'Running the tests.', 1), toolStart(2, 'c1'), toolDone(3, 'c1'),
  turnEnd(3), turnStart(3), usage(4, 1000, 800, 100, 50), message(5, 'The total now includes tax. Shall I add a test?'), turnEnd(5),
];

export const toJsonl = (lines: object[]): string => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
