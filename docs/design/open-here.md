# "Open here": which session this window has open

The Sessions view lists the sessions of every window. The title of the session this
window has open now is written in the theme's link colour, on a card and on an idle
row, and the other titles step back a little. This note records what the mark rests
on, as found on Windows with VS Code 1.147.0 on 2026-11-19.

**Owner request (2026-11-19).** "When I open a session I cannot tell from the
Sessions tab which one I am in." The owner keeps every tool in the side panel and
asked for both the side panel and the editor tab to be covered.

## What "open here" means

The session is on screen in this window, or in the place this window keeps it: the
tab in front of an editor group, the terminal in front, or the session a side panel
holds. Up to one session per place is marked, so a window with the three tools side
by side in one side panel can show three marks. The tool's logo on the card tells
them apart. VS Code does not tell an extension which side panel view is the visible
one (a context key, which only VS Code reads).

**Design call.** The mark is shown only when it is known. A wrong mark is worse
than none.

**How it looks — Owner decision (2026-11-19).** The title's colour and nothing else.
The owner saw a label ("Open here"), a bar down the card's edge with a ring beside
the state, and the title's colour with and without that ring, and chose the title
alone. So on screen the mark is colour only, and a folded idle line does not show
that the open session is among its rows. The words "Open here" stay in the page for
assistive technology: as the card's and the row's description, and in the name of
the idle line.

## What it rests on, per place

| Place | Signal | How fresh |
| --- | --- | --- |
| Claude Code, editor tab | The active tab of each editor group, matched to a record by its title, as the "seen" mark is (`tabSeen.ts`) | at once |
| Codex and Copilot, terminal | `window.activeTerminal` is the terminal the session runs in (`TerminalMatcher`) | at once |
| Codex, side panel | The one live session, not a terminal's, started at the root of this window's folder: Codex keeps one loaded | when Codex loads it |
| Claude Code, side panel | The saved state of the view: `sessionID` (below) | up to a minute |
| GitHub Copilot, Chat view | The saved state of the view: `sessionResource` (below) | up to a minute |
| Claude Code and Copilot, shown from a card | The click itself, until VS Code saves the view again | at once |

## The window's saved state

VS Code keeps what it remembers of a window in `state.vscdb`, a SQLite file in the
window's storage folder, beside each extension's own folder there
(`context.storageUri`). One table, `ItemTable(key, value)`. Journal mode `delete`,
so no `-wal` file: it is read as `immutable`, which takes no lock and creates no
file (`vscodeDb.ts`).

- `memento/webviewView.claudeVSCodeSidebar` and `…SidebarSecondary`: JSON with
  `webviewState`, the text the official extension's panel handed to the webview's
  own `setState`. That text is JSON again: `isFullEditor`, `sessionID`,
  `sessionUpdatedAt`. `sessionID` is the session the panel shows.
- `memento/interactive-session-view-copilot`: JSON of the Chat view. Its
  `sessionResource` (`scheme`, `path`) is `agent-host-copilotcli:/<hostId>` for a
  Copilot session, and `…/untitled-<id>` for a new chat nobody has written in. The
  same value holds the user's unsent text (`inputText`), which is never read.
- Codex's view (`memento/webviewView.chatgpt.sidebarSecondaryView`) saves nothing.

**VS Code writes this file about once a minute.** A view puts its state into the
storage only when the storage service asks (`onWillSaveState`), and that is the
60 second idle flush and the shutdown. Measured: writes 60.0, 60.0, 2.2 and 57.8
seconds apart. No command makes it flush. So after a switch inside a tool's own
panel the mark stays on the session that was open for up to a minute. The file's
own time is kept with what was read.

**The click closes most of that gap.** A session shown from a card is known at
once. It counts until a save made more than 5 seconds after the click, and from
then on the file counts, since at each save the view hands over its state as it is
then (`panelSessions`). The 5 seconds cover a save that lands before the panel has
taken the new session. A click counts only when the session went to the side
panel:

- it was shown: Claude Code's open command or link did not fail, and Copilot's
  link opened (a failed link falls back to the session picker, which marks nothing);
- Claude Code is set to open sessions in the side panel;
- the session has no tab of its own with its title. VS Code's opener and the
  official extension show such a session in its tab, which the tab rule sees for
  Claude Code and which is not seen for Copilot.

Without the window's file (a window with no workspace, a remote extension host)
nothing ends a click, so no click counts there and no side panel is marked.

**Only what is needed is kept.** The tools take the session from a saved value and
keep that, never the value itself: the Chat view's value also holds the unsent text.
A read that fails (the file being written) keeps what was known and is tried again
at the next look. A save redraws the view only when the session it names changed,
or when it ends a click; a tab event only when the session tabs in front changed.

## Why not other signals

- **Live processes.** One window had six Claude Code sessions alive at once: the
  official extension keeps a session running after the panel moves on. A Copilot
  session left while it works stays held until its turn ends.
- **A turn that just started.** Sessions also start turns by themselves (a
  background job that ends, a peer's message).
- **The session's own files** carry nothing about what is on screen.

## Limits

- Up to a minute behind after a switch made inside Claude Code's or Copilot's own
  panel. From a card, at once.
- A side panel that is closed still holds its session, and its card keeps the mark.
- A Copilot chat open in an editor tab is not seen: to an extension a chat tab does
  not say which session it holds.
- Codex is marked only while exactly one live side panel session was started at
  the root of this window's folder. Codex's files do not say which window a session
  is in: a second window on the same folder can make that one session look like
  this window's.
- A click can take the mark from a session in the other of Claude Code's two side
  panels until the next save: it is not known which panel the session went to.
- The keys and their shapes are VS Code's and the two extensions' own. A missing
  key or another shape reads as "not known", and no card is marked.
