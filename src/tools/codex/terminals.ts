// Which terminal of this window a Codex terminal session runs in. Pure; no VS Code import, so the
// terminals are opaque values. Fed by VS Code's shell integration: the command line a terminal ran,
// its folder and when it started and ended. No process list (design §4).
//
// The rule is never the wrong terminal: a session is matched only when exactly one terminal fits.
// A `codex` started before the extension listened, in a terminal without shell integration, or two
// runs that cannot be told apart leave the session unmatched.
import { isSamePath } from '../folders';

/** A run of `codex` started at most this long after the thread it opens is still that thread's run. */
const START_SLACK_MS = 5_000;
/** With several runs in one folder, only the one started this close to the thread counts. */
const NEAR_MS = 10_000;

interface Run<T> {
  terminal: T;
  cwd: string;
  startedAt: number;
}

/** True when the command line starts the Codex terminal UI: `codex`, `codex resume …`, `npx @openai/codex`, … */
export function isCodexCommand(commandLine: string): boolean {
  const tokens = commandLine.trim().split(/\s+/).map((t) => t.replace(/^["']|["']$/g, ''));
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? '')) i++; // VAR=value prefixes
  if (['npx', 'bunx', 'pnpx'].includes(tokens[i] ?? '')) i++;
  else if (tokens[i] === 'pnpm' && tokens[i + 1] === 'dlx') i += 2;
  while ((tokens[i] ?? '').startsWith('-')) i++; // options of the runner, e.g. `npx -y`
  const program = (tokens[i] ?? '').split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const name = program.replace(/\.(exe|cmd|ps1)$/, '').replace(/@[^@]*$/, '');
  if (!(name === 'codex' || (tokens[i] ?? '').toLowerCase().startsWith('@openai/codex'))) return false;
  // `codex exec` runs headless: it opens no session a person talks to.
  return tokens[i + 1] !== 'exec' && tokens[i + 1] !== 'e';
}

export class TerminalMatcher<T> {
  /** Runs of `codex` that have not ended, by terminal. */
  private readonly runs = new Map<T, Run<T>>();

  constructor(private readonly platform: NodeJS.Platform) {}

  started(terminal: T, commandLine: string, cwd: string | undefined, at: number): void {
    if (cwd === undefined || cwd === '' || !isCodexCommand(commandLine)) return;
    this.runs.set(terminal, { terminal, cwd, startedAt: at });
  }

  ended(terminal: T): void {
    this.runs.delete(terminal);
  }

  /**
   * The terminal running the Codex session started at `startedAt` in `cwd`; undefined unless exactly one
   * running `codex` in that folder fits.
   */
  find(cwd: string | undefined, startedAt: number | undefined): T | undefined {
    if (cwd === undefined || startedAt === undefined) return undefined;
    const fits = [...this.runs.values()]
      .filter((run) => isSamePath(run.cwd, cwd, this.platform) && run.startedAt <= startedAt + START_SLACK_MS);
    if (fits.length === 1) return fits[0]?.terminal;
    const near = fits.filter((run) => Math.abs(run.startedAt - startedAt) <= NEAR_MS);
    return near.length === 1 ? near[0]?.terminal : undefined;
  }
}
