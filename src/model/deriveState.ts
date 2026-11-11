// Which state a session is in. Pure; no file or VS Code access.
import type { SessionState } from './sessionRecord';

/** What the reader knows about a session when its state is derived. */
export interface StateInputs {
  registryStatus?: 'busy' | 'idle' | 'waiting';
  turnEnded: boolean;
  activeSubagents: number;
  subagentsBlocking: boolean;
  lastAssistantAt?: number;
  seenAt?: number;               // effective seen mark, undefined = never
}

/**
 * The session's state by the decision table, first match wins. An unknown or unrecognised
 * registry status is never guessed: it counts as not busy and not waiting.
 */
export function deriveState(i: StateInputs): SessionState {
  if (i.registryStatus === 'waiting') return 'waitingForYou';
  if (i.registryStatus === 'busy') {
    if (i.activeSubagents > 0 && (i.turnEnded || i.subagentsBlocking)) return 'waitingOnSubagents';
    if (i.turnEnded) return 'waitingOnBackground';
    return 'working';
  }
  if (i.activeSubagents > 0) return 'waitingOnSubagents';
  if (i.lastAssistantAt !== undefined && (i.seenAt === undefined || i.lastAssistantAt > i.seenAt)) return 'yourTurn';
  return 'idle';
}

/** A '?' followed only by whitespace, closing quotes, closing brackets and markdown emphasis. */
const CLOSING_QUESTION = /\?[\s"'’”›»)\]}*_`]*$/u;

/** True when the last meaningful character of `text` is '?'. */
export function endsWithQuestion(text: string | undefined): boolean {
  return text !== undefined && CLOSING_QUESTION.test(text);
}
