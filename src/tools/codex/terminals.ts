// Which terminal of this window a Codex terminal session runs in: the shared matcher, told what starts Codex. Pure.
import { TerminalMatcher as SharedMatcher } from '../terminalMatcher';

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

export class TerminalMatcher<T> extends SharedMatcher<T> {
  constructor(platform: NodeJS.Platform) {
    super(platform, isCodexCommand);
  }
}
