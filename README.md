# Agent Rollcall

**English** · [Türkçe](README.tr.md)

See your live Claude Code, Codex and GitHub Copilot sessions as cards in VS Code's bottom panel: what each one is doing, and which ones are waiting for you. Each window lists its own.

[![CI](https://github.com/mimemin/agent-rollcall/actions/workflows/ci.yml/badge.svg)](https://github.com/mimemin/agent-rollcall/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/mimemin/agent-rollcall?include_prereleases&sort=semver)](https://github.com/mimemin/agent-rollcall/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The Sessions panel with invented data: this window's cards of Claude Code and Codex sessions, those of other windows under a heading for each folder, and the folded lines for closed and idle sessions](docs/images/hero.png)

*Invented sample data, rendered outside VS Code with stand-in dark theme colours. Here **Show** is on, so the other windows' sessions follow this window's. The arrow beside a folder's name goes to that folder's window.*

![The status bar with three windows as tabs: webshop, which is this window, docs-site, and webshop-api with one session that waits](docs/images/window-tabs.png)

*The open windows as tabs in the status bar, drawn the same way. The filled dot is this window; the number counts the sessions that wait for you in another.*

## Why

With several AI coding sessions open, you have to visit each one to learn whether it is still working, waiting for a
permission, or done. Agent Rollcall reads the files Claude Code, OpenAI Codex and GitHub Copilot keep on your machine
and shows them in one view, without opening any of them.

## Features

- **See the state at a glance.** One card per busy session: what it is doing or waiting for, the end of its last
  message, plan progress, branch, model and tokens.
- **Know when you are needed.** A status bar item and a badge count the sessions that wait for you.
- **One window, its own sessions.** Each VS Code window lists the sessions of its folders. One line counts the
  others; **Show** lists them, grouped by repository and folder.
- **Jump to a session.** Click a card to go to its tab, terminal or side bar.
- **Go to its window.** A card or a folder heading of another window brings that window to the front, and the
  status bar lists the open windows as tabs (`Alt+1` to `Alt+9`, not on macOS). No window is reloaded, so nothing that runs
  in one is interrupted.
- **Peek without switching.** Rest the pointer on a card's message for the longer text, tokens and tasks.
- **Keeps its place.** Cards stay where you put them; activity never reorders them.
- **Picks up where you left off.** After a reload, ended sessions wait under one folded line, and a session cut off in
  the middle of its work comes back as an **Interrupted** card.

The panel is in English, or in Turkish when VS Code's display language is Turkish.

## Supported tools

| Tool | Where it runs | Worth knowing |
| --- | --- | --- |
| **Claude Code** | Terminal and the official VS Code extension | Everything the panel shows. |
| **OpenAI Codex** | `codex` in a terminal and the Codex VS Code extension | No subagents, peer names or background commands. *Waiting for you* means a command waits for your approval. |
| **GitHub Copilot** | `copilot` in a terminal and "Copilot CLI" sessions in VS Code's Chat view | No subagents, context size or plan progress. Inline completions are not listed. |

## Install

Install **Agent Rollcall** from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=mimemin.agent-rollcall), search for it
in VS Code's Extensions view, or run:

```sh
code --install-extension mimemin.agent-rollcall
```

It needs VS Code 1.95 or later. To build the package yourself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Getting started

1. Open the **Sessions** view in the bottom panel, beside Terminal, or run **Agent Rollcall: Show Sessions**.
2. Start or continue a session in any supported tool. Its card appears by itself.
3. Click a card to go to the session. Drag cards (or press Alt and an arrow key) to order them.

## Session states

| State | Meaning |
| --- | --- |
| **Working** | The session is doing its own work. |
| **Waiting on subagents** / **background work** | It produces nothing itself while something it started still runs. |
| **Waiting for you** | A permission or question dialog is open. |
| **Your turn** | The turn is finished and you have not looked at it. |
| **Unanswered question** | You looked at a question and have not answered it. |
| **Idle** | Finished, seen, nothing open. Folded into one line at the foot. |

Every state has an icon and a word, never colour alone. The full rules are in
[the guide](docs/guide.md#cards-and-states).

## Settings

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
| `agentRollcall.windowTabs.enabled` | `true` | Show the open windows as tabs in the status bar, with their keys. When it is off, a card of another window still goes to its window. |

## Commands

| Command | What it does |
| --- | --- |
| **Agent Rollcall: Show Sessions** | Shows and focuses the Sessions view. |
| **Agent Rollcall: Refresh Sessions** | Reads the tools' files again now, instead of at the next two-second check. |
| **Agent Rollcall: Choose View Mode** | Picks Auto, Cards or Rows from a list. |
| **Agent Rollcall: Next Window** / **Previous Window** | Goes to the next or previous open window, `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp` (outside the terminal, where these keys scroll). `Alt+1` to `Alt+9` go to a window by its tab. |

## Privacy

Agent Rollcall reads local files and shows them. Nothing else.

- **Read only.** It reads the files of the three tools and a few of VS Code's own records, never writes to them, and
  never opens a credentials file.
- **No network.** No requests and no telemetry.
- **No processes.** It starts none and reads no process list.
- **Little stored.** Session ids, times, card order and token counts, and while a window is open its folders and
  name, so the other windows can go to it. Never conversation text.
- **On screen.** Titles and parts of your messages are visible in the panel: keep that in mind when you share your
  screen.

Every file it reads and writes is listed in [docs/privacy.md](docs/privacy.md).

## Known limits

- The tools' files are undocumented. An update of a tool can change them; the panel then says so, or a field shows as
  unknown, until Agent Rollcall is updated.
- A session belongs to a window by its folder. Two windows on the same folder list each other's sessions.
- **Go to session** works for sessions of this window that run in VS Code, under
  [these rules](docs/guide.md#which-sessions-can-be-opened).
- Going to another window works for windows on a folder or a saved workspace on this machine. A window with no
  folder, an unsaved workspace of several folders, a remote window, and a window in Restricted Mode are not
  listed. While two or more windows are listed, `Alt+1` to `Alt+9` take the place of VS Code's own keys for the first
  nine editors of a group, and no longer reach a program in the terminal. On macOS these keys type characters, so
  they are not bound there.
- Progress shows only when the session keeps a task list, which is often switched off
  ([how to switch it on](docs/guide.md#progress)).
- The panel shows and jumps. You approve, answer and write prompts in the session itself.

## Status

**Early version.** This is 0.9.3 ([what changed](CHANGELOG.md)). It is covered by automated tests, and its
author uses it every day in VS Code on Windows.

- **Checked on Windows:** Claude Code, and GitHub Copilot's Chat view sessions.
- **Built on macOS, not checked through on Windows:** Codex, and `copilot` in a terminal.
- **Linux:** expected to work, not tried in a window.
- **Remote windows** (SSH, WSL, containers): not tested.

Versions whose files were read are listed under [compatibility](docs/guide.md#compatibility).

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and
try the extension against a synthetic set of sessions (`node scripts/demo-home.mjs`). Please report security issues privately, as
[SECURITY.md](SECURITY.md) describes. Everyone taking part is expected to follow the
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
