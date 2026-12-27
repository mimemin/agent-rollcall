# Going to another window — design

Date: 2026-12-27

## Intent

With several projects open, each in its own VS Code window, the panel already lists the other windows' sessions
(**Show**). A click on such a card only says "This session belongs to another VS Code window." The user then has to
find that window by hand.

A click should take the user there, the way a browser tab does: the window comes to the front and shows the session.
Nothing may restart on the way: no window is reloaded and no window's folder is changed, so sessions, terminals and
background work go on.

## Goals

- A click on a card of another window brings that window to the front and opens the session in it.
- A click on a folder heading of another window brings that window to the front.
- The status bar lists the open windows as tabs; a click, `Alt+1`…`Alt+9` or next/previous goes to one.
- The tabs and their keys can be switched off with one setting.

## Non-goals

- One window for every project (a multi-root workspace). Decided against: tools bind to the first folder.
- A list of projects kept by hand, and opening a project that has no window. VS Code opens projects.
- Remote windows (SSH, WSL, containers) and windows with no folder.

## Anti-goal

Any path on which the extension changes the folder of an existing window or reloads one. Every switch is
`vscode.openFolder` with `forceNewWindow: true` on a target that some open window already has; VS Code then brings
that window to the front instead of opening a new one (verified by hand on Windows, VS Code 1.151, for folders).
A switch is never attempted to a target no open window registered.

## Constraint that shapes it

No tool records which window a session is in (`src/tools/windowScope.ts`), and the extension knows only this
window's folders. A session started in a subfolder of a window's folder cannot be reached by opening its own folder:
that opens a new window on the subfolder. So each window has to say what it has open.

## Approaches

1. **Each window registers itself; a click switches to the registered window that holds the session's folder.**
   Chosen. Exact for nested folders, never opens a window that was not open.
2. **Open the session's own folder with `forceNewWindow`.** No registry, but wrong for a session below the window's
   folder, and it opens a new window when the session's window is closed.
3. **Keep the separate project-tabs extension and call it from here.** Two extensions for one behaviour, and the
   published one would depend on an unpublished one.

## How it works

### The window registry

`<globalStorage>/windows/` holds one small file per open window, written by that window:

- `target`: what reaches the window, its folder, or its saved workspace file;
- `folders`: its folders on disk;
- `name`: its name as VS Code shows it (`workspace.name`);
- `since`: when it registered; `at`: its last refresh.

A window refreshes its file every 5 s and deletes it when it closes. A file not refreshed for 15 s is a window that
is gone. A window with no folder, with only non-`file` folders, or with an unsaved multi-root workspace has no
target and does not register. The file name is a hash of the target as compared (`comparable`), so two spellings of
one folder are one window. The folder is watched, with the 5 s refresh as the fallback.

### Which window a session is in

The registered window with a folder that holds the session's folder, the deepest such folder winning, unless that
window is this one (then there is nowhere to go); the
folder the session started in is tried before the one it runs in now (as `windowScope` does). None: the card
behaves as it does today.

### A click on a card

Only when this window cannot open the session and a window was found: the card's action reads **Go to its window**,
and the click leaves a request for that window (`<hash>.open.json`: the record id and the time) and switches to it.
The window that finds a request for itself not older than 10 s deletes it and opens the record exactly as its own
click would. A request for a record it does not hold is dropped.

### A click on a folder heading

A heading whose folder a registered window holds is a button, **Go to this window**. No request is left.

### Window tabs

With two or more registered windows and the setting on, the status bar shows one item per window on the left, in
the order the windows registered: `●` this window, `○` another, the name, and for another window the number of its
sessions that need the user when there are any. Windows do not reorder; a new one is added at the end.

| Command | Key |
| --- | --- |
| Go to Window 1…9 | `Alt+1` … `Alt+9` |
| Next Window / Previous Window | `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp` |

`Alt+digit` rather than `Ctrl+Alt+digit`: on a Turkish keyboard the latter is AltGr and types `# $ { [ ] }`. On
macOS `Alt+digit` types characters itself, so it is not bound there. The keys are bound only while tabs are shown
(two or more windows, setting on), so a single window keeps VS Code's own keys. "Go to Window by Number" is added
to the default of `terminal.integrated.commandsToSkipShell`, so `Alt+digit` works while a terminal has the focus
(verified by hand); next and previous are not bound in the terminal, where the same keys scroll.
`agentRollcall.windowTabs.enabled` (on by default) removes the items and the keys; the card and heading clicks
stay.

## Rules kept

- No process, no network: the switch is a VS Code command.
- Nothing is written outside the extension's own storage.
- Shared code names no tool; the registry and the switch know nothing about tools.
- Both languages for every string and setting.
- Restricted Mode is left as it is: the extension does not run there, so such a window is not among the tabs.
  Running there is a separate decision.

## Left to the builder

File layout under `src/`, the tabs' glyphs and tooltips, test structure.
