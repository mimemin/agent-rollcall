/** The state a session is in, as the panel shows it. */
export type SessionState =
  | 'working' | 'waitingOnSubagents' | 'waitingOnBackground'
  | 'waitingForYou' | 'yourTurn'
  /** The last message asks the user something; they have seen it and neither answered nor set it aside. */
  | 'unanswered'
  | 'idle'
  /** Not running: a session this window had open before it was reloaded or restarted, not started again yet. */
  | 'closed';

export interface TokenTotals { input: number; output: number; cacheRead: number; cacheWrite: number }

export type TaskStatus = 'pending' | 'inProgress' | 'done';

export interface Progress { done: number; total: number; current?: string; items: { label: string; status: TaskStatus }[] }

/** Whether a command a session started in the background still runs, or how it ended. */
export type JobStatus = 'running' | 'done' | 'failed' | 'stopped';

/**
 * A command the session runs in the background: a build, a type check, a test run. `label` is the
 * short description the session gave the command, never the command line. `startedAt` and `endedAt`
 * are epoch ms.
 */
export interface BackgroundJob { status: JobStatus; label?: string; startedAt?: number; endedAt?: number }

/** Everything the panel knows about one session. Every field except id and state may be unknown. */
export interface SessionRecord {
  id: string;                 // `${source}:${sessionId}`
  source: string;             // the id of the tool that produced the record
  sessionId: string;
  state: SessionState;
  stateDetail?: string;       // what it waits for, e.g. 'input needed · Bash: npm run test'
  endsWithQuestion: boolean;
  /**
   * A closed session whose process ended in the middle of a turn: the window or the computer went down while it
   * worked or waited. Only on a closed record; left out otherwise.
   */
  interrupted?: true;
  stateSince?: number;        // epoch ms
  startedAt?: number;
  title?: string;
  peerName?: string;
  cwd?: string;
  /** The folder the session was started in, while it works in a git worktree it has moved into; left out otherwise. */
  originCwd?: string;
  /** The folder of the newest turn, where a reader records one apart from the start folder. */
  latestCwd?: string;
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
  /** Background commands: the running ones, and those that ended since the user's last prompt. Left out when there are none. */
  jobs?: BackgroundJob[];
  activeSubagents: number;
  /** While the card reads as waiting: the work it waits on that is known by name or time, oldest first. Left out otherwise. */
  waits?: { label?: string; since?: number }[];
  /** True when the user can stop waiting on that work: it may never end, and nothing else holds the session. */
  canStopWaiting?: boolean;
  entrypoint?: string;        // the tool's own word for how the session was started
}

export const zeroTokens = (): TokenTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
