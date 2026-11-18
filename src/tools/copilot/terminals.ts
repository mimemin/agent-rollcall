// What starts a Copilot session in a terminal. Pure.

/** First arguments of `copilot` that do their job and exit, with no session a person talks to. */
const NOT_A_SESSION = new Set(['help', 'version', 'update', 'login', 'logout', 'init', 'plugin', 'mcp']);
/** Options that print something and exit, or run one prompt without a person. */
const NOT_A_SESSION_OPTION = new Set(['-h', '--help', '-v', '--version', '-p', '--prompt']);

/** True when the command line starts the Copilot CLI for a person: `copilot`, `npx @github/copilot`, … */
export function isCopilotCommand(commandLine: string): boolean {
  const tokens = commandLine.trim().split(/\s+/).map((t) => t.replace(/^["']|["']$/g, ''));
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] ?? '')) i++; // VAR=value prefixes
  if (['npx', 'bunx', 'pnpx'].includes(tokens[i] ?? '')) i++;
  else if (tokens[i] === 'pnpm' && tokens[i + 1] === 'dlx') i += 2;
  while ((tokens[i] ?? '').startsWith('-')) i++; // options of the runner, e.g. `npx -y`
  const word = tokens[i] ?? '';
  const program = (word.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|ps1)$/, '').replace(/@[^@]*$/, '');
  if (program !== 'copilot') return false;
  const args = tokens.slice(i + 1);
  return !NOT_A_SESSION.has(args[0] ?? '') && !args.some((arg) => NOT_A_SESSION_OPTION.has(arg.split('=')[0] ?? ''));
}
