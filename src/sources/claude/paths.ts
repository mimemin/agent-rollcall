import { join } from 'node:path';

/**
 * The Claude Code config folder: the `agentRollcall.claudeHome` setting when it is set,
 * else `CLAUDE_CONFIG_DIR` (as Claude Code and its official extension use it), else `~/.claude`.
 */
export function resolveClaudeHome(setting: string | undefined, env: NodeJS.ProcessEnv, homedir: string): string {
  if (setting?.trim()) return setting;
  const fromEnv = env.CLAUDE_CONFIG_DIR;
  if (fromEnv?.trim()) return fromEnv;
  return join(homedir, '.claude');
}
