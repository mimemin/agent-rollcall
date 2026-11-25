// The session a Claude Code side panel holds, from what VS Code saved of the panel. Pure.
//
// The official extension's side panel keeps its state with the webview's own `setState`: a JSON text with the id of
// the session it shows (`sessionID`). VS Code stores that text under the view's key in the window's state
// (docs/design/claude-code-internals.md, "The side panel's session").

/** The keys of the two side panel views the official extension has (`claudeVSCodeSidebar`, `…Secondary`). */
export const CLAUDE_PANEL_KEYS: readonly string[] = [
  'memento/webviewView.claudeVSCodeSidebar', 'memento/webviewView.claudeVSCodeSidebarSecondary',
];

/** The view container of each panel view, as the official extension declares it (its `viewsContainers`). */
export const CLAUDE_PANEL_CONTAINERS: Readonly<Record<string, string>> = {
  'memento/webviewView.claudeVSCodeSidebar': 'workbench.view.extension.claude-sidebar',
  'memento/webviewView.claudeVSCodeSidebarSecondary': 'workbench.view.extension.claude-sidebar-secondary',
};

/** A session a panel holds, and the container of that panel. */
export interface PanelSession { sessionId: string; container: string }

/** The sessions the two panels hold, each with its panel's container. */
export function claudePanelSessions(values: ReadonlyMap<string, string>): PanelSession[] {
  return CLAUDE_PANEL_KEYS.flatMap((key) => {
    const sessionId = claudePanelSession(values.get(key));
    const container = CLAUDE_PANEL_CONTAINERS[key];
    return sessionId === undefined || container === undefined ? [] : [{ sessionId, container }];
  });
}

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
