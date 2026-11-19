// The session a Claude Code side panel holds, from what VS Code saved of the panel. Pure.
//
// The official extension's side panel keeps its state with the webview's own `setState`: a JSON text with the id of
// the session it shows (`sessionID`). VS Code stores that text under the view's key in the window's state
// (docs/design/claude-code-internals.md, "The side panel's session").

/** The keys of the two side panel views the official extension has (`claudeVSCodeSidebar`, `…Secondary`). */
export const CLAUDE_PANEL_KEYS: readonly string[] = [
  'memento/webviewView.claudeVSCodeSidebar', 'memento/webviewView.claudeVSCodeSidebarSecondary',
];

/** A session id as the registry has it: safe as a file name, so nothing else is taken for one. */
const SESSION_ID = /^[0-9A-Za-z-]{8,128}$/;

function parse(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The id of the session in a saved panel state; undefined for any other shape. */
export function claudePanelSession(value: string | undefined): string | undefined {
  const view = parse(value);
  if (typeof view !== 'object' || view === null) return undefined;
  const state = parse((view as { webviewState?: unknown }).webviewState);
  if (typeof state !== 'object' || state === null) return undefined;
  const id = (state as { sessionID?: unknown }).sessionID;
  return typeof id === 'string' && SESSION_ID.test(id) ? id : undefined;
}
