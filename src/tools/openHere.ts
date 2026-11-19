// Which sessions this window has open: the part every tool shares. Pure.
//
// A card is marked "open here" only when that is known (docs/design/open-here.md): the tab in front of an editor
// group, the terminal in front, or the session a side panel holds. A wrong mark is worse than none.

/** A session this extension showed in a side panel, and when (epoch ms). */
export interface Opened { sessionId: string; at: number }

/**
 * How long after a click a save of the window still counts as made before the panel took the new session. The panel
 * hands its state over within moments of showing a session; a save in between would bring back the session before.
 */
export const CLICK_GRACE_MS = 5000;

/**
 * The sessions a tool's side panels hold: what VS Code last saved of them, unless this extension showed a session
 * there since. VS Code saves a panel's state about once a minute, so a session shown from a card is known by the
 * click first, and by the saved state from the first save after it. Without a saved state there is no window file to
 * end the click, and nothing is known.
 */
export function panelSessions(saved: readonly string[], savedAt: number | undefined, opened: Opened | undefined): string[] {
  if (savedAt === undefined) return [];
  if (opened !== undefined && opened.at + CLICK_GRACE_MS > savedAt) return [opened.sessionId];
  return [...saved];
}

/** Whether a click still decides, so that a new save of the window, even with the same values, can change the marks. */
export const clickPending = (savedAt: number | undefined, opened: Opened | undefined): boolean =>
  opened !== undefined && savedAt !== undefined && opened.at + CLICK_GRACE_MS > savedAt;
