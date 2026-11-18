// Which terminal of this window a tool's terminal session runs in. Pure; no VS Code import, so the terminals
// are opaque values. Fed by VS Code's shell integration: the command line a terminal ran, its folder and when
// it started and ended. No process list.
//
// The rule is never the wrong terminal: a session is matched only when exactly one terminal fits. A run
// started before the extension listened, in a terminal without shell integration, or two runs that cannot be
// told apart leave the session unmatched.
import { isSamePath } from './folders';

/** A run started at most this long after the session it opens is still that session's run. */
const START_SLACK_MS = 5_000;
/** With several runs in one folder, only the one started this close to the session counts. */
const NEAR_MS = 10_000;

interface Run<T> {
  terminal: T;
  cwd: string;
  startedAt: number;
}

export class TerminalMatcher<T> {
  /** Runs of the tool that have not ended, by terminal. */
  private readonly runs = new Map<T, Run<T>>();

  constructor(private readonly platform: NodeJS.Platform, private readonly startsTool: (commandLine: string) => boolean) {}

  started(terminal: T, commandLine: string, cwd: string | undefined, at: number): void {
    if (cwd === undefined || cwd === '' || !this.startsTool(commandLine)) return;
    this.runs.set(terminal, { terminal, cwd, startedAt: at });
  }

  ended(terminal: T): void {
    this.runs.delete(terminal);
  }

  /** The terminal running the session started at `startedAt` in `cwd`; undefined unless exactly one run in that folder fits. */
  find(cwd: string | undefined, startedAt: number | undefined): T | undefined {
    if (cwd === undefined || startedAt === undefined) return undefined;
    const fits = [...this.runs.values()]
      .filter((run) => isSamePath(run.cwd, cwd, this.platform) && run.startedAt <= startedAt + START_SLACK_MS);
    if (fits.length === 1) return fits[0]?.terminal;
    const near = fits.filter((run) => Math.abs(run.startedAt - startedAt) <= NEAR_MS);
    return near.length === 1 ? near[0]?.terminal : undefined;
  }
}
