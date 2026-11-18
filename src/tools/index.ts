// The tools the extension runs, each as the factory that creates it.
import { CLAUDE_FACTORY } from './claude/claudeTool';
import { CODEX_FACTORY } from './codex/codexTool';
import { COPILOT_FACTORY } from './copilot/copilotTool';
import type { ToolFactory } from './tool';

/** Every tool the extension can run, in the order their records are listed. */
export const TOOL_FACTORIES: readonly ToolFactory[] = [CLAUDE_FACTORY, CODEX_FACTORY, COPILOT_FACTORY];
