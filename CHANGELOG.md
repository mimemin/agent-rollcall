# Changelog

All notable changes to Agent Rollcall are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

The first version, planned as 0.1.0. It stays here until it has been accepted in a real VS Code window.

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
  reads *Waiting on background work* until it ends, whether you have seen its last message or not.
- After a reload or restart of the window, the sessions that were open in it keep their cards as **Closed** until
  they run again; a click opens the session, and the **×** on the card removes it.
- Exact progress (`4/9`, a bar and the current item) for sessions that use Claude Code's task tools; nothing is shown
  otherwise.
- A preview when the pointer rests on a card's message, or on Space, with a token breakdown, the task list, a
  longer part of the last message and the actions *Go to session*, *Copy name* and *Mark as seen*.
- The tool a session belongs to, as its logo in the tool's colour on every card and every idle row, and as a *Tool*
  row in the preview.
- *Go to session* opens the session's tab in the official Claude Code extension, for sessions that extension runs in
  the current window. Other sessions say why they cannot be opened. No process is ever started.
- Seen marks: a session becomes *Your turn* when it finishes a turn you have not looked at, and is marked seen when
  you click it, use *Mark as seen* or switch to its tab.
- Cards never move by themselves. Drag a card, or use Alt and an arrow key, to reorder; the order and the seen marks
  are shared by all VS Code windows and survive restarts.
- A status bar item, **Sessions: N**, counting the active sessions, with a hover that lists them and their states.
  The view's tab carries a badge with the number of sessions that need you.
- View modes *Auto*, *Cards* and *Rows*, changed with one button in the view's title bar that moves to the next
  mode at every press, and a layout that adapts to wide, narrow and short panels.
- Colours, fonts and borders taken from the active VS Code theme; the panel carries no palette of its own beyond the
  tool logos.
- English and Turkish UI.
- Settings `agentRollcall.viewMode`, `agentRollcall.claudeHome`, `agentRollcall.claudeCode.enabled` (on by default;
  off, Claude Code's sessions are neither read nor shown) and `agentRollcall.previewDelayMs`.
- Read-only access to Claude Code's files, no network requests, no telemetry and no processes started.

[Unreleased]: https://github.com/mimemin/agent-rollcall/commits/HEAD
