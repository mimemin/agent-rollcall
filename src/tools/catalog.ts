// The tools the extension knows, looked up by the `source` of a record. Pure; no VS Code API.
import { CLAUDE_INFO } from './claude/info';
import { CODEX_INFO } from './codex/info';
import { COPILOT_INFO } from './copilot/info';
import type { ToolInfo } from './toolInfo';

/** Every known tool, in the order they are listed. */
export const TOOLS: readonly ToolInfo[] = [CLAUDE_INFO, CODEX_INFO, COPILOT_INFO];

/** The tool whose id is `source`; undefined for a source no tool claims. */
export function toolInfo(source: string): ToolInfo | undefined {
  return TOOLS.find((tool) => tool.id === source);
}

/** A model id as the card shows it: shortened by its tool's rule, unchanged when the tool has none or is unknown. */
export function cardModel(source: string, model: string): string {
  const shorten = toolInfo(source)?.shortModel;
  return shorten === undefined ? model : shorten(model);
}
