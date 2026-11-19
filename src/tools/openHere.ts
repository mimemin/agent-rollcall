// Which sessions this window has open: the part every tool shares. Pure.
//
// A card is marked "open here" only when that is known (docs/design/open-here.md): the tab in front of an editor
// group, the terminal in front, or the session a side panel holds. A wrong mark is worse than none.

/** A session this extension opened in a side panel, and when (epoch ms). */
export interface Opened { sessionId: string; at: number }

/**
 * The sessions a tool's side panels hold: what VS Code last saved of them, unless this extension opened a session
 * there since. VS Code saves a panel's state about once a minute, so a session opened from a card is known by the
 * click first, and by the saved state from the next save on.
 */
export function panelSessions(saved: readonly string[], savedAt: number | undefined, opened: Opened | undefined): string[] {
  if (opened !== undefined && (savedAt === undefined || opened.at > savedAt)) return [opened.sessionId];
  return [...saved];
}
