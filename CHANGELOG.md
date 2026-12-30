# Changelog

All notable changes to Agent Rollcall are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

0.8.0 is the first published version. The versions before it are builds the author installed from a package file and
used.

## [Unreleased]

## [0.9.3] - 2026-12-30

### Fixed

- Codex: a session that starts agents, or has its commands reviewed automatically, is one card again. Each agent and
  each **Guardian review** was listed as a session of its own: two sessions, one of them with three agents, were ten
  cards. The session's card now says how many of its agents work, as a Claude Code card does.

## [0.9.2] - 2026-12-28

### Fixed

- Claude Code: a card no longer lists a background command as running long after it was over. Claude Code writes no
  end for a command stopped from its task list, a monitor that timed out or a command cut off with its process, so
  the card kept it, and the session read **Waiting on background work** because of it. Such a command now leaves the
  card when Claude Code next lists what still runs (after it compacts the conversation), or reads as stopped when a
  restarted session reports it. Until one of the two happens it still reads as running.

## [0.9.1] - 2026-12-27

No change to the extension itself.

### Changed

- The README shows the panel as it is now, with the arrow that goes to another window, and the window tabs of the
  status bar. It has a Turkish copy, `README.tr.md`, linked from its first line.

## [0.9.0] - 2026-12-27

### Added

- A card of another window's session reads **Go to its window**: a click brings that window to the front and the
  window opens the session. The heading over another window's folder goes to that window too. No window is reloaded
  and no window's folder changes, so what runs in them goes on.
- With two or more windows open, the status bar lists them as tabs, with the number of sessions that wait for you
  in each. `Alt+1` to `Alt+9` go to a window, also from a terminal (not on macOS); **Next Window** and
  **Previous Window** (`Ctrl+Alt+PageDown`, `Ctrl+Alt+PageUp`) step through them. The keys are taken only while
  tabs are shown. Setting `agentRollcall.windowTabs.enabled`.

### Changed

- Each open window writes a small file about itself (its folder, its name and two times) into the extension's own
  storage, and deletes it when it closes: that is how one window finds another.

### Fixed

- GitHub Copilot: the notice that Copilot "writes something this build does not know" no longer appears for a command
  Copilot refused because it had no rule for it and nobody to ask, nor for the sessions of another program that runs
  the Copilot agent. Such sessions are not listed, as before.

## [0.8.1] - 2026-12-23

No change to the extension itself.

### Changed

- The page in the Marketplace and on GitHub shows the current README, with its release and build badges.

## [0.8.0] - 2026-12-23

The first published version, on the Visual Studio Marketplace.

### Changed

- After **Show**, this window's cards stay first and the other windows' sessions stand under one heading per
  folder, in the card list and in the idle list. A heading names the repository and the folder, each behind its
  own icon; the repository is left out when it is the folder's own name. A card is dragged only within its group.
- A closed session is no longer a card: it is a row under one folded line at the foot, **N closed sessions**, with
  **×** per row and **Remove all**. An **Interrupted** session stays a card.

## [0.7.0] - 2026-12-23

Not published.

### Changed

- A window lists only its own sessions: those of the folders it has open, in the panel, the view's badge and the
  status bar item. One line at the foot of the panel says how many sessions other windows have, and how many of them need
  you; **Show** lists them too. Set `agentRollcall.sessionsFrom` to `allWindows` for the earlier behaviour. A
  window with no folder lists everything.
- A Codex session continued from another folder, and a GitHub Copilot session resumed from one, are listed by the
  window of that folder.

## [0.6.7] - 2026-11-25

Not published.

### Added

- Codex and Copilot sessions get the **Interrupted** (Yarıda kesildi) card too: a session of this window whose
  turn was running or waiting on you when the window or the computer went down comes back as a closed card that
  says so. A turn the user stopped, a Copilot shutdown after the answer, and a Copilot Chat view turn already
  quiet for 30 minutes do not count. The card goes away when the session runs again, with its **×**, or after
  seven days. Sessions that ended cleanly still leave the panel.

## [0.6.6] - 2026-11-25

Not published.

### Added

- A Claude Code card closed by a reload or a shutdown while its session was working or waiting on you reads
  **Interrupted** (Yarıda kesildi) instead of Closed. A turn the user stopped does not count. It goes away like
  any closed card. Codex and Copilot keep no closed cards yet.

## [0.6.5] - 2026-11-25

Not published.

### Fixed

- A side panel's session is marked open here only while its panel is the one shown: a Claude Code panel that the
  Chat view (or another container) replaced no longer keeps its mark, and the other way round. A session shown from
  a card takes the mark from the panel it replaced at once.

## [0.6.4] - 2026-11-25

Not published.

### Fixed

- A Claude Code card follows a model or effort switch at the next request the session sends, mid-turn included,
  instead of at the next answer; an API error no longer shows `<synthetic>` as the model.
- A Copilot card no longer shows a subagent's model and effort as the session's, and drops the effort when the
  session switches to a model that takes none.

## [0.6.3] - 2026-11-25

Not published.

### Fixed

- A Copilot Chat view card shows the title VS Code shows for the session, not its first message cut at the start.
- A title made from a first message reads from its start (Copilot and Codex).
- A card's message starts at the start of a sentence: the card shows the last sentences that fit its lines. A last
  sentence longer than the card is shown from its start and cut at its end; on the one line of the rows layout the
  card shows the last sentence.

## [0.6.2] - 2026-11-19

Not published.

### Fixed

- The open session's title is no longer given to a session that was not shown in the side panel: one that could not
  be opened, one shown in its own tab instead, or a Copilot session whose link fell back to the session picker.
- A Codex session of another window, opened on a folder below this one's, is no longer taken for this window's.
- In a window without a workspace a click no longer marks a session for good.
- A save of the window that could not be read no longer clears the marks for a minute.
- Only the session is kept from the Chat view's saved state, not the unsent text beside it.
- File tabs and the window's saves no longer redraw the view when the open sessions did not change.

## [0.6.1] - 2026-11-19

Not published.

### Changed

- The session this window has open is shown by its title: written in the theme's link colour, while the other
  titles are a little fainter. The "Open here" label of 0.6.0 is gone from the screen and stays for screen readers.

## [0.6.0] - 2026-11-19

Not published.

### Added

- **Open here.** A card, an idle row and the folded idle line say which session this window has open: the editor
  tab or the terminal in front, or the session a tool's side panel holds. A session opened from a card is marked at
  once; after a switch inside Claude Code's or GitHub Copilot's own panel the mark can be up to a minute behind.
  Nothing is marked where that cannot be known.

## [0.5.8] - 2026-11-19

Not published.

### Fixed

- Reading VS Code's record of its Chat view sessions leaves no file beside it, also while VS Code does not hold it.
- A GitHub Copilot card whose chat was deleted in VS Code opens the Chat view's session picker, not a session that
  is gone.
- Old chats that VS Code still shows as unread are no longer read on every pass.

## [0.5.7] - 2026-11-19

Not published.

### Fixed

- A GitHub Copilot card no longer goes before you can open it when the answer came after you left the chat. VS Code
  ends such a session seconds after its turn; its card now stays as *Your turn* for as long as VS Code itself
  shows the chat as unread, and goes when you open it.

## [0.5.6] - 2026-11-19

Not published.

### Fixed

- Clicking a GitHub Copilot card of the Chat view opens the session itself. Earlier builds opened a second copy of
  it, of the "Copilot CLI" kind: the history without the confirmation the session was waiting on, and a second
  client on a running session. The card now finds the session in VS Code's own record, which it only reads, and
  opens it the way VS Code's own links do: in its chat tab when it has one, else in the Chat view, with nothing
  reopened or moved.

### Removed

- `agentRollcall.copilot.openByLink`, added in 0.5.5: its link opened the same copy.

## [0.5.5] - 2026-11-19

Not published.

### Added

- `agentRollcall.copilot.openByLink`, off by default: a click opens a GitHub Copilot session in the Chat view
  directly, by a link that VS Code handles, with no tab on the way and no picker. VS Code asks before it follows
  such a link; telling it not to ask again applies to every link that opens a local file or folder.

## [0.5.4] - 2026-11-19

Not published.

### Changed

- Clicking a GitHub Copilot card for a session that is working or waiting for you also opens the Chat view's
  session picker, so the session is one pick away instead of behind whatever chat the view was showing.

## [0.5.3] - 2026-11-18

Not published.

### Fixed

- Clicking a GitHub Copilot card no longer loses a pending confirmation. A session that is working or waiting for
  you is not reopened or moved: the click brings back its chat tab, or else the Chat view as it is.

## [0.5.2] - 2026-11-18

Not published.

### Changed

- Clicking a GitHub Copilot card goes to where the session is: its chat tab if it has one, otherwise the Chat view.
  Before, a session of the Chat view always opened as a new tab in the editor area.

## [0.5.1] - 2026-11-18

Not published.

### Fixed

- The 0.5.0 package held the 0.4.0 bundle, so it showed no GitHub Copilot card. `npm run package` now bundles first.

## [0.5.0] - 2026-11-18

Not published.

### Added

- GitHub Copilot sessions appear as cards: `copilot` in a terminal and "Copilot CLI" sessions in VS Code's Chat view,
  read from `~/.copilot` with no hook. A card reads *Waiting for you* while a permission request or a question from
  the agent is unanswered. Clicking opens the session's chat tab or its terminal. Settings:
  `agentRollcall.copilot.enabled` and `agentRollcall.copilotHome`.
- `npm run check:formats` also checks GitHub Copilot's files.

## [0.4.0] - 2026-11-18

Not published.

### Added

- A card that waits on background work names the oldest thing it waits on (the command's description, or *A
  subagent*) and how long that has run. When nothing but such work holds the session, the card carries a **×**,
  *Don't wait for this*: a dev server or a watcher that never ends no longer keeps the card as *Waiting on
  background work* for good. The session stops waiting on what runs now; work it starts later is waited on again.
  The mark is stored beside the seen marks and shared by all windows.
- When a tool's files hold a shape this build does not know (a note it cannot read, a background command answered
  without a task id, a registry status word it has never seen, a Codex session file that never names its session),
  the view says so in one line above the cards, naming the tool and its version, and the **Agent Rollcall** output
  channel gets one line per kind. Before, such a change showed as a wrong state and nothing else. What the file
  held is never written anywhere.
- `npm run check:formats` (in a clone): reads every Claude Code and Codex file on the machine through the same
  readers and reports the versions seen, the entry types not read and the shapes not known; for after an update of
  either tool.

## [0.3.1] - 2026-11-18

Not published.

### Fixed

- A Claude Code session could read *Idle* while a subagent it started was not done: the subagent had stopped with a
  background command of its own still running, or the session had woken it with a message. Such a session now reads
  *Waiting on subagents* until the subagent reports that it has nothing left.

## [0.3.0] - 2026-11-17

Not published.

### Added

- **OpenAI Codex sessions** as cards beside the Claude Code ones, with the green Codex logo: sessions of the `codex`
  terminal UI and of the Codex VS Code extension (`openai.chatgpt`). A Codex card reads *Working*, *Waiting for you*
  (a command waits for your approval), *Your turn*, *Unanswered question* or *Idle*, and shows the title, the last
  message, the command it runs, the plan as progress, branch, folder, model · effort and tokens. Headless runs
  (`codex exec`) are not listed. The files read are described in `docs/design/codex-internals.md`.
- Clicking a Codex terminal session shows the terminal it runs in, when exactly one terminal of the window started
  `codex` for it; switching to that terminal marks it seen. Clicking a Codex extension session opens the Codex side
  bar, and its action reads **Open Codex**.
- Settings `agentRollcall.codexHome` and `agentRollcall.codex.enabled`.

### Fixed

- On macOS a change another window made to the seen marks or the card order just as the panel started could take
  three seconds to show: the folder watcher can miss a change in its first moments. The panel now reads the file
  once more right after it starts watching.

## [0.2.1] - 2026-11-17

Not published.

### Fixed

- A session that had moved into a git worktree could not be opened from the window that started it: a click
  said it belonged to another VS Code window. Such a session now counts by the folder it was started in. It also
  keeps its card as **Closed** after a reload of that window, like the window's other sessions.

## [0.2.0] - 2026-11-17

Not published. What changed since 0.1.0, found in daily use.

### Added

- The tool a session belongs to, as its logo in the tool's colour on every card and every idle row, and as a *Tool*
  row in the preview. The logos are the only colours in the panel that do not come from the VS Code theme.
- A setting, `agentRollcall.claudeCode.enabled`, on by default. When it is off, Claude Code's sessions are neither
  read nor shown.

### Changed

- The preview opens when the pointer rests on a card's message (on its title, for a card that has no message yet),
  no longer anywhere on the card. Where the panel has room the preview leaves those lines uncovered, so a click
  there still goes to the session. After its **×** or Escape it stays closed until the pointer has left them.
- A session whose turn ended while a command it started in the background still runs reads *Waiting on background
  work* whether you have looked at it or not. Before, it read *Your turn* until you looked at it. A last message
  that ends with a question still makes it *Your turn*, and so does the end of the command if the session stays
  quiet.
- The layout button in the view's title bar switches between the view modes *Auto* and *Rows* at every press,
  instead of opening a list. Like VS Code's own view buttons it shows the icon of the mode a press moves to; its
  tooltip names that mode and the one in use. *Cards* is chosen with **Agent Rollcall: Choose View Mode** in the
  Command Palette, or in the settings.
- The status bar hover shows the sessions as a list, one item each. The item of a working session is its state and
  title; what it is doing is on its card.

### Fixed

- In a narrow panel the preview covered its card, came back right after it was closed, and kept a click from
  reaching the card.
- The status bar hover was redrawn every few seconds while a session worked, which showed as a flicker.

## [0.1.0] - 2026-11-12

Not published. The first build.

### Added

- A **Sessions** view in the bottom panel that shows every live interactive Claude Code session on the machine as a
  card: state and how long it has lasted, title, what the session is doing or waiting for, the end of its last
  message, peer name with a copy button, branch, model and effort, and tokens processed.
- Five states: *Working*, *Waiting on subagents* (or *Waiting on background work*), *Waiting for you*, *Your turn*
  (marked "question" when the last message ends with one) and *Idle*. Idle sessions collapse into one line pinned
  to the bottom edge of the panel, which expands upward.
- A sixth state, *Unanswered question*: a session whose last message ends with a question keeps its card after you
  have looked at it, until you reply or move it to the idle sessions with the **×** on the card. It counts among
  the sessions that need you.
- Background commands of a session (a build, a type check, a test run) as one line on the card, such as
  `Background: 1 failed · 2 running · 1 done`, and as a list in the preview. A session with a command still running
  stays on a card after you have seen its last message.
- After a reload or restart of the window, the sessions that were open in it keep their cards as **Closed** until
  they run again; a click opens the session, and the **×** on the card removes it.
- Exact progress (`4/9`, a bar and the current item) for sessions that use Claude Code's task tools; nothing is shown
  otherwise.
- A preview on hover, or on Space, with a token breakdown, the task list, a longer part of the last message and the
  actions *Go to session*, *Copy name* and *Mark as seen*.
- *Go to session* opens the session's tab in the official Claude Code extension, for sessions that extension runs in
  the current window. Other sessions say why they cannot be opened. No process is ever started.
- Seen marks: a session becomes *Your turn* when it finishes a turn you have not looked at, and is marked seen when
  you click it, use *Mark as seen* or switch to its tab.
- Cards never move by themselves. Drag a card, or use Alt and an arrow key, to reorder; the order and the seen marks
  are shared by all VS Code windows and survive restarts.
- A status bar item, **Sessions: N**, counting the active sessions, with a hover that lists them and their states.
  The view's tab carries a badge with the number of sessions that need you.
- View modes *Auto*, *Cards* and *Rows*, and a layout that adapts to wide, narrow and short panels.
- Colours, fonts and borders taken from the active VS Code theme; the panel carries no palette of its own.
- English and Turkish UI.
- Settings `agentRollcall.viewMode`, `agentRollcall.claudeHome` and `agentRollcall.previewDelayMs`.
- Read-only access to Claude Code's files, no network requests, no telemetry and no processes started.

[Unreleased]: https://github.com/mimemin/agent-rollcall/compare/v0.9.3...HEAD
[0.9.3]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.9.3
[0.9.2]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.9.2
[0.9.1]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.9.1
[0.9.0]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.9.0
[0.8.1]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.8.1
[0.8.0]: https://github.com/mimemin/agent-rollcall/releases/tag/v0.8.0
[0.6.2]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#062---2026-11-19
[0.6.1]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#061---2026-11-19
[0.6.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#060---2026-11-19
[0.5.8]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#058---2026-11-19
[0.5.7]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#057---2026-11-19
[0.5.6]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#056---2026-11-19
[0.5.5]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#055---2026-11-19
[0.5.4]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#054---2026-11-19
[0.5.3]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#053---2026-11-18
[0.5.2]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#052---2026-11-18
[0.5.1]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#051---2026-11-18
[0.5.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#050---2026-11-18
[0.4.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#040---2026-11-18
[0.3.1]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#031---2026-11-18
[0.3.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#030---2026-11-17
[0.2.1]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#021---2026-11-17
[0.2.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#020---2026-11-17
[0.1.0]: https://github.com/mimemin/agent-rollcall/blob/HEAD/CHANGELOG.md#010---2026-11-12
