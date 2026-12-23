# This window's sessions: design

Status: approved by the owner on 2026-12-23 (approach A of the three offered). This note
changes one decision of the v1 design (§5.14, "one screen for everything").

## Intent

**Owner request (2026-12-23).** With three VS Code windows open, every window's Sessions
tab lists every window's sessions. Each window should list only its own.

**Goals**

- The panel, its badge and the status bar item of a window speak about that window's
  sessions only.
- A session of another window that waits for the user is still noticed, and can be
  looked at, without leaving the window.

**Non-goals**

- Telling two windows on the same folder apart.
- Opening another window's session from here (still refused, as before).
- Any new state shared between windows.

**Anti-goals**

- A session that becomes unreachable: whatever the rule gets wrong must stay one click away.
- Losing another window's card order or seen marks.
- Starting a process or reading the process list.

## Approaches

1. **By folder (picked).** A session belongs to a window when the folder it runs for is
   inside one of the window's folders. Works for all three tools with what is already
   read. Two windows on the same or nested folders both list the session.
2. **By process tree.** Exact for Claude Code, but needs the process list, which the
   extension promises never to read, and says nothing for Codex or Copilot.
3. **By what the window shows** (tabs, side panels, terminals). Misses every session
   running in the background of its own window.

For the other windows' sessions the owner was offered: a summary line that expands (A,
picked), hidden with no line (B), and a filtered list with global counts (C).

## Which sessions are this window's

A record is this window's when any of these holds:

1. The window has no folder on disk (no workspace, or only remote or virtual folders).
2. The record is a closed card. Closed cards are remembered per window already.
3. The window can open it (`checkCanOpen`), which covers a session in one of this
   window's terminals whatever its folder is.
4. Its folder is not known.
5. One of its folders is inside a folder of the window. Its folders are
   `originCwd ?? cwd`, and `latestCwd` where a reader sets it.
6. It has been inside one while this window has had these folders: a session that
   moves (into a worktree, or resumed elsewhere) does not leave the window that
   listed it, also while its start folder is not read yet. Added after the review.

Per tool:

- **Claude Code:** `originCwd` already keeps a session that moved into a git worktree
  with the window that started it. While its transcript is still being read such a
  session in a worktree outside the folder counts as another window's; it arrives
  when the read ends.
- **Codex:** `cwd` is the folder the thread started in. A new `latestCwd` carries the
  folder of the latest turn (`turn_context.cwd`), so a thread continued from another
  folder is listed there too.
- **Copilot:** `session.resume` carries `context.cwd`; it replaces the folder taken from
  `session.start`.

The setting `agentRollcall.sessionsFrom` is `thisWindow` (default) or `allWindows`. With
`allWindows` every record is this window's and the panel has no summary line: the
behaviour of 0.6.x.

## The panel

Under the cards, above the idle line and pinned to the bottom edge with it, one
line while other windows have records:

    6 sessions in other windows · 1 needs you      [Show]

The second part is left out when nobody there needs the user. **Show** lists every
window's records together, in the shared card order, and the line becomes:

    Showing the sessions of every window           [This window only]

The choice lasts while the window runs; it is not saved. It does not change the badge or
the status bar item.

When this window has no record but others do, the empty text reads "No live sessions in
this window.", not "No live sessions.".

The panel is "loaded" when this window has a record, or every tool has finished its first
read. Another window's record alone does not end the loading line.

## Where the rule applies

Only to what is drawn: the view model (list and badge) and the status bar item with its
hover. The tools, the readers, `prune`, `reorder`, the seen marks and the handling of
webview messages keep working on every record. A drag in a filtered list moves only the
listed cards' slots.

## Known limits

- Two windows on the same folder list each other's sessions; a window on a parent folder
  lists the sessions of the folders below it.
- A session in a folder no window has open (a terminal outside VS Code, a worktree nobody
  opened) is in no window's list; it is in every window's summary line.
- A Copilot Chat view session isolated in a git worktree outside the window's folder would
  be counted as another window's. Not verified: no such session was at hand.
- Paths are compared as written: a junction, symlink or mapped drive to the same folder
  does not match.

## Left to the builder

The wording of the strings (English and Turkish), the line's look (the theme's colours,
no new fixed colour, in the style of the idle line), and the names inside the code.

## Release

Version 0.7.0 with a changelog section; README, the package description and
`docs/design/open-here.md` say what the panel now lists. No tag, release, pull request or
merge without the owner's word.
