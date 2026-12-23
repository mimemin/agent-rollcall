# Agent Rollcall

See your live Claude Code, Codex and GitHub Copilot sessions as cards in VS Code's bottom panel: what each one is doing, and which ones are waiting for you. Each window lists its own.

[![Latest release](https://img.shields.io/github/v/release/mimemin/agent-rollcall?include_prereleases&sort=semver)](https://github.com/mimemin/agent-rollcall/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

If you run several AI coding sessions at once, you usually have to open each one to learn whether it is still
working, waiting for a permission, or done. Agent Rollcall reads the files Claude Code, OpenAI Codex and GitHub Copilot keep on
your machine and shows the window's sessions in one view, without opening any of them. Cards stay where you put them; activity never
reorders them.

![The Sessions panel with invented data: cards of Claude Code, Codex and Copilot sessions, and the folded lines for other windows, closed sessions and idle ones](docs/images/hero.png)

*The panel at about 820 × 480 with invented sample data, rendered in a browser from the extension's own webview
code with stand-in Dark Modern theme colours.*

> **Status: pre-release.** No version has been published yet. The current build is 0.8.0
> ([what changed](CHANGELOG.md)). Its behaviour is covered by automated tests, and its author uses it every day in
> VS Code on Windows. Codex and GitHub Copilot support were built on macOS. On Windows, Copilot's Chat view sessions
> have been checked; Codex, and `copilot` in a terminal, have not been checked through there. Nobody else has tried
> either, and they have not run on Linux. Agent Rollcall is an independent project. It is not made by, endorsed by or affiliated with Anthropic,
> OpenAI or GitHub; see
> [Trademarks](#trademarks).

## What it shows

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

## Supported tools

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

## Install

Agent Rollcall is not on the Visual Studio Marketplace. Install it from a release file:

1. Download `agent-rollcall-<version>.vsix` from the [Releases](https://github.com/mimemin/agent-rollcall/releases) page.
2. In VS Code, open the Extensions view, choose **Views and More Actions (`…`) → Install from VSIX…** and pick the
   file. From a terminal, `code --install-extension agent-rollcall-<version>.vsix` does the same.

It needs VS Code 1.95 or later. To build the `.vsix` yourself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Use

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

### Which sessions can be opened

**Go to session** works only for a session that the official Claude Code extension (`anthropic.claude-code`) runs
and whose folder is open in the current VS Code window. A session that has moved into a git worktree counts by the
folder it was started in, so it still opens from the window that started it. Sessions of another VS Code window
(listed after **Show**), or started from a terminal, are not opened; clicking one tells you why.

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

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `agentRollcall.viewMode` | `auto` | `auto`, `cards` or `rows`. |
| `agentRollcall.sessionsFrom` | `thisWindow` | Which sessions a window lists: its own, with one line for the others, or with `allWindows` every session on this machine. |
| `agentRollcall.claudeHome` | empty | Folder that holds Claude Code's data. Empty means `CLAUDE_CONFIG_DIR` when it is set, else `~/.claude`. User settings only: a workspace cannot set it. |
| `agentRollcall.claudeCode.enabled` | `true` | Show Claude Code sessions. When it is off, Claude Code's files are not read. |
| `agentRollcall.codexHome` | empty | Folder that holds Codex's data. Empty means `CODEX_HOME` when it is set, else `~/.codex`. User settings only. |
| `agentRollcall.codex.enabled` | `true` | Show Codex sessions. When it is off, Codex's files are not read. |
| `agentRollcall.copilotHome` | empty | Folder that holds GitHub Copilot's data. Empty means `COPILOT_HOME` when it is set, else `~/.copilot`. User settings only. |
| `agentRollcall.copilot.enabled` | `true` | Show GitHub Copilot sessions. When it is off, Copilot's files are not read. |
| `agentRollcall.previewDelayMs` | `350` | Milliseconds the pointer rests on a card's message before the preview opens. |

### Commands

| Command | What it does |
| --- | --- |
| **Agent Rollcall: Show Sessions** | Shows and focuses the Sessions view. |
| **Agent Rollcall: Refresh Sessions** | Reads the tools' files again now, instead of at the next two-second check. |
| **Agent Rollcall: Choose View Mode** | Picks Auto, Cards or Rows from a list. |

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

## Privacy

Agent Rollcall reads local files and shows them. Nothing else.

- **Read only.** From the Claude Code folder (`~/.claude` by default) it reads the small registry file each running
  session keeps under `sessions/`, the session transcripts under `projects/`, and the subagent transcripts and meta
  files beside them. It never writes anything in that folder. It never opens the credentials file
  (`.credentials.json`) or the `.key` files next to the registry files.
- **Read only, Codex.** From the Codex folder (`~/.codex` by default) it lists `thread-writer-locks/`, reads the
  session files under `sessions/` of the live sessions and the titles in `session_index.jsonl`. It never writes
  anything in that folder, and never opens `auth.json`, `config.toml` or Codex's databases.
- **Read only, GitHub Copilot.** From the Copilot folder (`~/.copilot` by default) it lists `session-state/` and the
  session folders in it, and reads `events.jsonl` and `workspace.yaml` of the live sessions. It never writes anything
  in that folder, and never opens Copilot's databases, logs or configuration.
- **Read only, VS Code.** From VS Code's own storage it reads the saved state of the current window (`state.vscdb`),
  to know which session a side panel shows, and the record of the Chat view's sessions (`agent-host.db`), to find,
  name and open a Copilot session. From those it keeps ids and titles, never the unsent text in the chat box.
- **Read only, repository names.** When you press **Show**, it reads the `.git` folder or file of each other
  window's session folders, or of the folders above them, to name the repository: `config`, and for a worktree
  `commondir`. Only the last part of the `origin` address is kept, in memory; the address is never stored or shown. A folder on
  another machine (a UNC path) is not read.
- **A changed file format is said, not hidden.** The files these tools write are undocumented and move under
  their updates. When a reader meets a shape it does not know where a state depends on it, the view shows one line
  above the cards naming the tool and its version, and the **Agent Rollcall** output channel (View → Output) gets
  one line per kind of shape. The line names the kind, never what the file held. The cards keep working from what
  the reader could read; the state in question may be off until the reader is updated. Please report the version
  in an issue. In a clone, `npm run check:formats` reads every local file, not only the live sessions
  ([CONTRIBUTING.md](CONTRIBUTING.md#after-a-tool-update)).
- **No network.** It makes no network request: no telemetry, no update check, no remote fonts or scripts. The
  panel's webview runs under a strict Content Security Policy and loads only the extension's own files.
- **No processes.** It starts no shell and no other process, and reads no process list.
- **What it stores.** Two small files in VS Code's global storage folder for this extension:
  - `state.json`: the seen marks (a session id and a timestamp each), the time the extension first ran (sessions
    you never marked count as seen at that time), and the card order (a list of session ids);
  - `token-cache.json`: token totals of finished subagent transcripts, so a restart does not read them again. Each
    entry holds four token counts, the file's size and modification time and when the entry was last used, keyed
    by a SHA-256 hash of the file's path. No path, title or text is stored.

  In VS Code's storage for the workspace, the extension keeps the list of sessions that were open in this window,
  so their cards can come back after a reload: a session id, when it started and when it last ran. No path, title
  or text.

  VS Code itself keeps your settings and whether the idle list is expanded. Transcript text is never stored.
- **On screen.** The panel, the preview and the status bar hover show titles and parts of your sessions' messages.
  Keep that in mind when you share your screen.

## Compatibility

| | Status |
| --- | --- |
| Claude Code | File formats observed in Claude Code 2.1.319 and 2.1.322. |
| Official Claude Code extension | `anthropic.claude-code` 2.1.322; how it opens a session was read from its code, not run. |
| OpenAI Codex | File formats observed in the Codex CLI 0.169.0 and the Codex extension `openai.chatgpt` 26.1111.21308, on macOS. |
| GitHub Copilot | File formats observed in agent versions 1.0.108 to 1.0.114 (VS Code 1.146 and 1.147), on macOS and Windows. |
| VS Code | 1.95 or later, desktop. |
| Windows | Developed and unit-tested on Windows 11, where its author uses it every day. GitHub Copilot's Chat view sessions were checked there; Codex, and `copilot` in a terminal, were not checked through. |
| macOS | The unit tests pass, and Codex and GitHub Copilot support were built and tried in a VS Code window on macOS (Apple silicon). |
| Linux | Expected to work (paths come from the home folder, no shell is used), but untested in a window. The CI workflow is set up to run the unit tests on Ubuntu as well as Windows. |

The extension runs on your local machine. In a remote window (SSH, WSL, a container) it reads the local Claude Code
folder, and remote sessions cannot be opened from it. This has not been tested.

## How it works and its limits

Claude Code writes a small registry file for every running session and a transcript of each conversation. Agent
Rollcall checks the registry every two seconds and whenever its folder changes, reads each transcript on from where
it last stopped, and counts subagent tokens in the background. The formats it relies on, and what is still
unverified about them, are described in [docs/design/claude-code-internals.md](docs/design/claude-code-internals.md).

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
  [docs/design/codex-internals.md](docs/design/codex-internals.md). A session is live while Codex keeps its lock
  file; a lock that a crash left behind counts only while its session was active in the last twelve hours.
  *Waiting for you* is read from a command Codex wrote with a request to leave its sandbox and has not run yet; when
  approvals are granted automatically, a card can read *Waiting for you* for a moment. Headless runs (`codex exec`)
  are not listed.
- **No actions.** The panel shows and jumps. You approve permissions, answer questions and send prompts in the
  session itself.

## Roadmap

Each tool is read by its own "source" that turns its files into session records; the panel, the status bar and
the stored state know no tool by name. Claude Code, Codex and GitHub Copilot are implemented. Still to be checked
through on Windows: Codex, and `copilot` in a terminal.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and
try the extension against a synthetic set of sessions (`node scripts/demo-home.mjs`). Please report security issues
privately, as [SECURITY.md](SECURITY.md) describes. Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Trademarks

Agent Rollcall is an independent, non-commercial open-source project. It is not made by, endorsed by, sponsored by
or affiliated with Anthropic, OpenAI, GitHub, Microsoft, Google or any other company whose product it reads or
names.

- *Claude* and *Claude Code* are trademarks of Anthropic, PBC. *OpenAI* and *Codex* are trademarks of OpenAI.
  *Visual Studio Code* is a trademark of Microsoft Corporation. Every other product name on this page is a trademark of its owner.
- These names are used for one purpose: to say which tool a session belongs to and which software the extension
  works with. No name is used in a way meant to suggest a partnership or an approval.
- The logos in the panel identify the tools, are drawn from [Simple Icons](https://simpleicons.org) (CC0) and belong
  to their owners.
- The [MIT licence](LICENSE) covers this project's own code, documentation and icon. It grants no right in anyone
  else's names, logos or marks.

**If you own one of these marks** and want the way it is used here changed or removed, open an
[issue](https://github.com/mimemin/agent-rollcall/issues) and say which one. It will be changed or taken out
promptly; no formal notice is needed.

## License

[MIT](LICENSE)
