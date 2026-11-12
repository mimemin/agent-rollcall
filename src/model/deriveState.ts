// Which state a session is in. Pure; no file or VS Code access.
import type { SessionState } from './sessionRecord';

/** What the reader knows about a session when its state is derived. */
export interface StateInputs {
  /** The session has no process: this window had it open in an earlier run. */
  closed?: boolean;
  registryStatus?: 'busy' | 'idle' | 'waiting';
  turnEnded: boolean;
  /** Unfinished subagents written to recently, foreground or background. */
  activeSubagents: number;
  /** The background ones among them: the only ones that can run while the session is not busy. */
  activeBackground: number;
  subagentsBlocking: boolean;
  /** Background commands of the session that still run; none when left out. */
  runningJobs?: number;
  lastAssistantAt?: number;
  seenAt?: number;               // effective seen mark, undefined = never
  /** The last message ends with a question to the user. */
  endsWithQuestion?: boolean;
  /** When the user last set this session's question aside without answering; undefined = never. */
  dismissedAt?: number;
}

/** Whether `deriveState` decides from its not-busy rows, where only background subagents count. */
export function isNotBusyBranch(registryStatus: StateInputs['registryStatus']): boolean {
  return registryStatus !== 'waiting' && registryStatus !== 'busy';
}

/**
 * The session's state by the decision table, first match wins. An unknown or unrecognised
 * registry status is never guessed: it counts as not busy and not waiting.
 */
export function deriveState(i: StateInputs): SessionState {
  if (i.closed === true) return 'closed';
  if (i.registryStatus === 'waiting') return 'waitingForYou';
  if (i.registryStatus === 'busy') {
    if (i.activeSubagents > 0 && (i.turnEnded || i.subagentsBlocking)) return 'waitingOnSubagents';
    if (i.turnEnded) return 'waitingOnBackground';
    return 'working';
  }
  // A foreground subagent runs only inside a busy turn: one left unfinished (interrupted) says nothing here.
  if (i.activeBackground > 0) return 'waitingOnSubagents';
  if (i.lastAssistantAt !== undefined && (i.seenAt === undefined || i.lastAssistantAt > i.seenAt)) return 'yourTurn';
  // Seen is not answered: a question stays in view until the user replies or sets it aside.
  if (i.endsWithQuestion === true && i.lastAssistantAt !== undefined
    && (i.dismissedAt === undefined || i.lastAssistantAt > i.dismissedAt)) return 'unanswered';
  // Seen, but a command it started still runs: it stays in view until that ends.
  if ((i.runningJobs ?? 0) > 0) return 'waitingOnBackground';
  return 'idle';
}

/** A '?' followed only by whitespace, closing quotes, closing brackets and markdown emphasis. */
const CLOSING_QUESTION = /\?[\s"'’”›»)\]}*_`]*$/u;

/** True when the last meaningful character of `text` is '?'. */
export function endsWithQuestion(text: string | undefined): boolean {
  return text !== undefined && CLOSING_QUESTION.test(text);
}
