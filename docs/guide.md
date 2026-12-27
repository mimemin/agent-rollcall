# Agent Rollcall in detail

The [README](../README.md) is the short version. This page says how every part behaves.

- [Cards and states](#cards-and-states)
- [Using the panel](#using-the-panel)
- [Which sessions can be opened](#which-sessions-can-be-opened)
- [Codex and Copilot sessions](#codex-and-copilot-sessions)
- [Progress](#progress)
- [How it works and its limits](#how-it-works-and-its-limits)
- [Compatibility](#compatibility)

## Cards and states

Each session that is busy or needs you gets a card. A card shows, top to bottom:

1. **State**, with an icon and a word (never colour alone), and how long the session has been in that state. In
   front of that time sits the small logo of the tool the session belongs to, in the tool's colour; a screen reader
   says the tool's name after the title.
2. **Title** of the session, as the tool named it.
3. **Progress**, such as `4/9` with a bar and the current item, only when it is known exactly (see [Progress](#progress)).
4. **Background commands**, such as `Background: 1 failed · 2 running · 1 done`, when the session started commands
   in the background (a build, a type check, a test run): how many still run and how the others ended. Ended ones
   stay until your next prompt in that session. The card never shows a command line; the preview lists each command
   under the short description the session gave it.
5. **What it is doing or waiting for**, such as `Bash: npm run test`, then the end of the last message the agent wrote: the last sentences that fit, from the start of one.
6. **Footer**, under a thin line: git branch on the left; model · effort and the tokens the session has processed so
   far on the right. The model is shown without its `claude-` prefix; the preview has the full id. A `+` after the
   token count means its subagents have not all been counted yet. The session's peer name, the name you give another
   session to message this one, is in the preview with a copy button.

The six states:

| State | Meaning |
| --- | --- |
| **Working** | The session is doing its own work. If subagents run beside it, the chip adds how many. |
| **Waiting on subagents** | The session produces nothing itself while subagents it started are still running; the chip shows how many. When it waits on other background work instead, such as a long shell command, the card says **Waiting on background work**. A session whose turn has ended is also in this state while a command it started in the background still runs, whether you have looked at it or not; only a last message that ends with a question makes it **Your turn** meanwhile. The card names the oldest thing it waits on and how long that has run. Work that may never end (a dev server, a watcher) would keep the card here for good, so such a card carries a **×**, *Don't wait for this*: the session stops waiting on what runs now and goes back to its usual state; anything it starts later is waited on again. |
| **Waiting for you** | A permission or question dialog is open in the session. The card shows what it is waiting for and, when known, the tool call. |
| **Your turn** | The turn is finished and you have not looked at it since. If the last message ends with a question, the chip adds "question". |
| **Unanswered question** | The last message ends with a question, and you have looked at it without answering. The card stays where it is, marked with a question mark, until you reply or move it to the idle sessions with the **×** in its corner. A newer question brings it back. |
| **Idle** | The turn is finished, you have seen it, and it left no question open. Idle sessions leave the grid and collapse into one "N idle sessions" line pinned to the bottom edge of the panel, like a footer; it expands upward to a plain list of titles, each with its tool's logo and age. When every session is idle, the panel says "No active sessions." above it. |

**After a reload or restart.** Reloading the window, or restarting VS Code, ends every session. The official
extension brings the session tabs back, but starts a session again only when you first show its tab. Until then
the sessions that were open in this window are kept under one folded line at the foot, **N closed sessions**: a row
each, with its title and the time since it last ran. A session that was still working or waiting on you when the
window or the computer went down keeps a card instead, drawn as an outline and reading **Interrupted**, so you know
its last task did not finish; a turn you stopped yourself does not count. Click a row or a card to open the session;
it turns back into a normal card once the session runs.
It opens where you keep Claude Code, by the official setting **Claude Code: Preferred Location**. If that setting
says editor tab while the window has no session tab, the extension asks first whether to open it in the side bar;
choosing the side bar changes that setting, and nothing else ever does.
A closed session goes away when it starts again, when you remove it with its **×** or with **Remove all**, or after
seven days; removing it does not delete the session. Closed sessions are not counted in the status bar or in the
tab's badge.

Codex and Copilot sessions that end cleanly leave the panel as before. A Codex or Copilot session of this window
whose turn was still running, or waiting on you, when the window or the computer went down comes back the same
way, as an **Interrupted** card, and goes away the same way. A turn you stopped yourself does not count, nor
does a Copilot Chat view turn that had already gone quiet for half an hour.

"Finished" and "asking whether to continue" look the same in Claude Code's files, so the card shows the end of the
last message and leaves the judgement to you. The "question" mark is a heuristic: the message ends with `?`.

The title of a session is written in the theme's link colour when this window has that session open: in the
editor tab or the terminal in front, or in the tool's side panel while that panel is the one shown. The other titles
are a little fainter. Up to one session per place is marked, so a window with several tools open can show several. A
session opened from a card is marked at once. After a switch made by hand, between panels or inside Claude Code's or GitHub
Copilot's own panel the mark can be up to a minute behind, because VS Code saves a panel's state only that often.
Where the extension cannot know, no card is marked.

A field that cannot be read shows as unknown or is left out. Nothing is estimated.

## Using the panel

- **Open the view.** The **Sessions** view lives in the bottom panel, beside Terminal and Problems. Run
  **Agent Rollcall: Show Sessions** from the Command Palette, or click the status bar item. The view never opens or
  focuses itself. You can drag it elsewhere; it adapts to its size.
- **This window's sessions.** The view lists the sessions of the folders the window has open. A session is listed
  by the folder it was started in (a session that moved into a git worktree stays with its window), and always when
  the window can open it, when its folder is not known, or when the card is a closed one; a session once seen in the
  window's folders stays until those folders change. While other windows have sessions, one line at the foot of the
  panel counts them and those that need you; **Show** lists every window's sessions
  until you press **This window only**: this window's cards first, then one group per folder of the others, under a
  heading with the folder's repository (from its `origin` remote) and name. A card is dragged within its group. A
  window with no folder lists everything, and
  `agentRollcall.sessionsFrom` set to `allWindows` lists everything in every window. Two windows on the same folder
  list each other's sessions, a window on a parent folder lists those of the folders below it, and a session in a
  folder no window has open is only counted in that line.
- **Status bar.** The item reads **Sessions: N**, where N counts this window's active sessions: every one that is
  not *Idle*. It takes the warning colour while a session is *Waiting for you*. Its hover lists the active sessions,
  the ones that need you first, and has a link that opens the panel; it works while the panel is closed. Each
  session is one item: its state, its title, and what it waits for or the end of its last message. A working
  session's item stops at the title; what it is doing is on its card. The view's tab carries a badge with the
  number of sessions that need you (*Waiting for you*, *Your turn* or *Unanswered question*).
- **Go to a session.** Click a card, or focus it and press Enter. This opens the session's tab in the official
  Claude Code extension, the terminal a Codex or GitHub Copilot session runs in, the Codex side bar, or a
  GitHub Copilot chat, and marks the session as seen. See [which sessions can be opened](#which-sessions-can-be-opened).
- **Preview.** Rest the pointer on a card's message (the lines under its title), or focus the card and press Space,
  to see more: state, tool, peer name, branch and folder, model and effort, a token breakdown with the current
  context size, the task list when known, a longer part of the last message, and the buttons **Go to session**,
  **Copy name** and **Mark as seen**. The preview stays inside the panel, so a short panel shows less of it. Only
  the message opens it (the title, on a card that has no message yet), and where the panel has room it leaves
  those lines uncovered, so a click there still goes to the session. Escape or its **×** closes it, and it then
  stays closed until the pointer has left those lines.
- **Reorder.** Drag a card, or focus it and press Alt and an arrow key. The order is remembered across restarts and
  shared by all VS Code windows. New sessions are added at the end; existing cards keep their place.
- **Seen.** A session counts as seen when you click its card, use **Mark as seen**, or switch to its tab from
  another tab. Every finished turn becomes *Your turn*, even when its tab was already in front; a turn that ended
  while a command it started in the background still runs becomes *Your turn* when that command has ended. Seeing
  a question is not answering it: a seen session whose last message ends with a question stays a card, as
  *Unanswered question*.
- **View modes.** The layout button in the view's title bar switches between **Auto** (cards, and one-line rows
  when the panel is short) and **Rows**. Like VS Code's own view buttons, it shows the icon of the mode a press
  moves to; its tooltip names that mode and the one in use. A third mode, **Cards**, keeps cards in a short panel
  too: pick it with **Agent Rollcall: Choose View Mode** in the Command Palette or in the settings.

The UI is in English, or in Turkish when VS Code's display language is Turkish.

## Which sessions can be opened

**Go to session** works only for a session that the official Claude Code extension (`anthropic.claude-code`) runs
and whose folder is open in the current VS Code window. A session that has moved into a git worktree counts by the
folder it was started in, so it still opens from the window that started it. A session started from a terminal is
not opened; clicking it tells you why.

**Another window's session.** After **Show**, a card of a session whose folder is open in another VS Code window
reads **Go to its window**: a click brings that window to the front, and the window opens the session when it can.
The heading over that window's folder does the same without opening a session. The window is the one that has the
session's folder open, the deepest folder when windows are nested; when that is this window, the card stays as
it was. No window is reloaded and no window's folder
changes, so sessions, terminals and background work go on. When no open window has the folder, the click tells you
why the session cannot be opened, as before.

**Window tabs.** With two or more windows open, the status bar lists them on the left: `●` for this window, `○`
for another, with the number of its sessions that wait for you. They stand in the order the windows joined the
list; a window that is reloaded joins again at the end. Click a tab, press `Alt+1` to `Alt+9`, or use **Next
Window** and **Previous Window** (`Ctrl+Alt+PageDown` and `Ctrl+Alt+PageUp`). The keys are taken only while tabs
are shown. `Alt+1` to `Alt+9` also work while a terminal has the focus, unless you have set
`terminal.integrated.commandsToSkipShell` yourself (then add `agentRollcall.switchWindowAt` to it); next and
previous are left to the terminal there, where the same keys scroll. On macOS `Alt` and a digit type characters,
so only next and previous are bound. Windows of another VS Code profile are not listed.
`agentRollcall.windowTabs.enabled` switches the tabs and the keys off.

**Codex.** A session of the `codex` terminal UI opens its terminal when that terminal is in this window and
Agent Rollcall saw `codex` start there: VS Code's shell integration reports which terminal ran `codex`, in which
folder and when. The match is made only when exactly one terminal fits, so a session started before the window was
last reloaded, in a terminal without shell integration, or in one of two terminals that ran `codex` in the same
folder at about the same time, is not opened; clicking it tells you why. For `cd` and `codex`, use two commands
rather than `cd … && codex`, so the terminal reports the right folder. A session of the Codex extension opens the
Codex side bar (the action reads **Open Codex**); the side bar shows the conversation you had there, since the
extension offers no way to pick one. Switching to a Codex session's terminal marks it seen.

**GitHub Copilot.** A session goes back to where you have it, when its folder is open in this window: its chat tab if
it has one, otherwise the Chat view. Nothing is reopened or moved on the way, so a confirmation the session is
waiting on stays where it is. The card finds the session in VS Code's own record of its Chat view sessions, which it
only reads. Where that record does not name the session, the click brings the Chat view forward with its session
picker open, and you pick the session there. A session of `copilot`
in a terminal opens its terminal under the same rules as Codex: shell integration must have seen
`copilot` start there, and exactly one terminal must fit.

The reason is safety. Asking the official extension to open a session that is live in another process can lead it
to start a second Claude Code process on that session. Agent Rollcall never does that, and never starts any process
itself. If two VS Code windows have the same folder open, the folder check cannot tell them apart; the official
extension then asks you before it opens a session that is held elsewhere.

## Codex and Copilot sessions

| Tool | What its card shows | What it does not show |
| --- | --- | --- |
| **Claude Code** (terminal and the official VS Code extension) | Everything above. | — |
| **OpenAI Codex** (the `codex` terminal UI and the Codex VS Code extension `openai.chatgpt`) | Working, Waiting for you (a command waiting for your approval), Your turn, Unanswered question and Idle; title, last message, the command it runs, the plan as progress when Codex keeps one, branch, folder, model · effort and tokens. | Peer names and subagents (Codex has none in its files), background commands, and closed sessions: a Codex session that ends leaves the panel, and only one cut off by a reload or a shutdown comes back, as **Interrupted**. |
| **GitHub Copilot** (`copilot` in a terminal and "Copilot CLI" sessions in VS Code's Chat view) | Working, Waiting for you (a permission request or a question from the agent), Your turn, Unanswered question and Idle; title, last message, the tool it runs, branch and folder, model and effort, tokens. | Subagents, context size and plan progress. Inline completions and other chat session types are not listed. |

Codex marks a session as live with a lock file while it keeps the session loaded. Two consequences:

- After **Reload Window**, a conversation in the Codex side bar has no card until you send it the next message:
  Codex reloads it only then.
- Starting a new conversation in the Codex side bar unloads the previous one, so its card goes, even though you
  can switch back to it there.

GitHub Copilot's terminal sessions leave the list when `copilot` exits. Closing a session in VS Code's Chat view
leaves no trace in Copilot's files, so its card cannot follow at once: with nothing running and no new activity for
30 minutes it reads *Idle*, and after 12 hours without activity it leaves the list. A session closed while it waits
for your answer keeps reading *Waiting for you* until then.

VS Code may also end a Chat view session seconds after its answer, when you had already left the chat. Its card
then stays as *Your turn* for as long as VS Code itself shows that chat as unread, and goes when you open it.

## Progress

A card shows progress (`4/9`, a thin bar and the current item; the whole list in the preview) only for a session that
keeps a task list with Claude Code's own task tools (`TaskCreate` and `TaskUpdate`, or the older `TodoWrite`).
For Codex it shows the plan Codex keeps with its `update_plan` tool, when it keeps one.
Otherwise it shows none. No percentage is guessed from anything else.

Those tools are often off. In Claude Code 2.1.322 they were on by default only for a fixed list of older models; for
newer models a session had no task tool unless the environment Claude Code runs in set
`CLAUDE_CODE_ENABLE_TODO_TOOLS=true`. This was observed in that version's shipped code and in a test session. It is
not documented behaviour and may change in any release.

**Tip:** when the tools are available, ask the agent to keep its task list up to date while it executes a plan, for
example with a rule in your `CLAUDE.md`. Then the card shows how far the plan has got.

## How it works and its limits

Each tool is read by its own "source" that turns its files into session records; the panel, the status bar and the
stored state know no tool by name.

Claude Code writes a small registry file for every running session and a transcript of each conversation. Agent
Rollcall checks the registry every two seconds and whenever its folder changes, reads each transcript on from where
it last stopped, and counts subagent tokens in the background. The formats it relies on, and what is still
unverified about them, are described in [docs/design/claude-code-internals.md](design/claude-code-internals.md).

- **Undocumented files.** These formats are Claude Code internals, not a public interface. A Claude Code update can
  rename, move or drop any field. When that happens the affected field shows as unknown, or a card shows less, until
  Agent Rollcall is updated. A file it cannot read affects only its own card.
- **Which sessions are listed.** Every live interactive Claude Code session of the window's folders, from VS Code
  or a terminal; the sessions of other folders are counted, and listed on request. Headless and scripted runs are
  not listed. Paths are compared as written: a junction, symlink or mapped drive to the same folder does not match.
- **Live or not.** A session counts as live while some process holds its pid. If a registry file lingers after its
  process exited and the system has given that pid to another program, the stale session stays listed.
- **Seen by tab.** Switching to a session's tab marks it seen only when the tab's title matches exactly one session's
  title. The official extension shortens long tab titles; for those, click the card or use **Mark as seen**.
- **Opening sessions.** Limited to sessions of the official extension in the current window, as described
  [above](#which-sessions-can-be-opened).
- **Codex.** Codex's files are internals too, described in
  [docs/design/codex-internals.md](design/codex-internals.md). A session is live while Codex keeps its lock
  file; a lock that a crash left behind counts only while its session was active in the last twelve hours.
  *Waiting for you* is read from a command Codex wrote with a request to leave its sandbox and has not run yet; when
  approvals are granted automatically, a card can read *Waiting for you* for a moment. Headless runs (`codex exec`)
  are not listed.
- **No actions.** The panel shows and jumps. You approve permissions, answer questions and send prompts in the
  session itself.

## Compatibility

| | Status |
| --- | --- |
| Claude Code | File formats observed in Claude Code 2.1.318 to 2.1.357. |
| Official Claude Code extension | `anthropic.claude-code` 2.1.322; how it opens a session was read from its code, not run. |
| OpenAI Codex | File formats observed in the Codex CLI 0.169.0 and the Codex extension `openai.chatgpt` 26.1111.21308, on macOS. |
| GitHub Copilot | File formats observed in agent versions 1.0.108 to 1.0.114 (VS Code 1.146 and 1.147), on macOS and Windows. |
| VS Code | 1.95 or later, desktop. |
| Windows | Developed and unit-tested on Windows 11, where its author uses it every day. GitHub Copilot's Chat view sessions were checked there; Codex, and `copilot` in a terminal, were not checked through. |
| macOS | The unit tests pass, and Codex and GitHub Copilot support were built and tried in a VS Code window on macOS (Apple silicon). |
| Linux | Expected to work (paths come from the home folder, no shell is used), but untested in a window. The CI workflow is set up to run the unit tests on Ubuntu as well as Windows. |

The extension runs on your local machine. In a remote window (SSH, WSL, a container) it reads the local Claude Code
folder, and remote sessions cannot be opened from it. This has not been tested.
