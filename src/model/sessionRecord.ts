/** The state a session is in, as the panel shows it. */
export type SessionState =
  | 'working' | 'waitingOnSubagents' | 'waitingOnBackground'
  | 'waitingForYou' | 'yourTurn' | 'idle'
  /** Not running: a session this window had open before it was reloaded or restarted, not started again yet. */
  | 'closed';

export interface TokenTotals { input: number; output: number; cacheRead: number; cacheWrite: number }

export type TaskStatus = 'pending' | 'inProgress' | 'done';

export interface Progress { done: number; total: number; current?: string; items: { label: string; status: TaskStatus }[] }

/** Everything the panel knows about one session. Every field except id and state may be unknown. */
export interface SessionRecord {
  id: string;                 // `${source}:${sessionId}`
  source: string;             // 'claude-code'
  sessionId: string;
  state: SessionState;
  stateDetail?: string;       // what it waits for, e.g. 'input needed · Bash: npm run test'
  endsWithQuestion: boolean;
  stateSince?: number;        // epoch ms
  startedAt?: number;
  title?: string;
  peerName?: string;
  cwd?: string;
  branch?: string;
  model?: string;
  effort?: string;
  /** True until the main transcript has been read once to its end; left out otherwise. */
  loading?: boolean;
  /** `subagents` is left out until every subagent transcript of the session has been counted. */
  tokens?: { main: TokenTotals; subagents?: TokenTotals; contextSize?: number };
  lastOutput?: string;
  lastOutputAt?: number;
  activity?: string;          // e.g. 'Bash: npm run test'
  progress?: Progress;
  activeSubagents: number;
  entrypoint?: string;        // 'claude-vscode' | 'cli' | …
}

export const zeroTokens = (): TokenTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
