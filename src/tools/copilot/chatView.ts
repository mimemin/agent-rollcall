// The session VS Code's Chat view shows, from what VS Code saved of the view. Pure.
//
// The Chat view keeps `sessionResource` in its saved state: for a Copilot session of the agent host,
// `agent-host-<provider>:/<hostId>` (docs/design/copilot-internals.md, "The Chat view's session"). Nothing else of
// that state is read: it also holds the user's unsent text.

/** The key of the Chat view's saved state in the window's state. */
/** The view container of the Chat view, VS Code's own. */
export const CHAT_VIEW_CONTAINER = 'workbench.panel.chat';

export const CHAT_VIEW_KEY = 'memento/interactive-session-view-copilot';

const HOST_SCHEME = /^agent-host-([a-z][a-z0-9-]*)$/;
const PLAIN_PATH = /^\/[A-Za-z0-9_-]+$/;

/**
 * The session the saved Chat view state names, as the agent host's own record has it (`<provider>:/<hostId>`,
 * the `owner_session_uri` of `agentHost.ts`); undefined for a chat of another kind or any other shape.
 */
export function chatViewOwner(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let view: unknown;
  try {
    view = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof view !== 'object' || view === null) return undefined;
  const resource = (view as { sessionResource?: unknown }).sessionResource;
  if (typeof resource !== 'object' || resource === null) return undefined;
  const { scheme, path } = resource as { scheme?: unknown; path?: unknown };
  const provider = typeof scheme === 'string' ? HOST_SCHEME.exec(scheme)?.[1] : undefined;
  return provider !== undefined && typeof path === 'string' && PLAIN_PATH.test(path) ? `${provider}:${path}` : undefined;
}
