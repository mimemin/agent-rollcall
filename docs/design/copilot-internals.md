# GitHub Copilot internals — spike notes (draft)

**Draft.** The file layout and field lists below were first read on 2026-11-18
from two finished Copilot sessions on a Windows 11 machine and from the built-in
Copilot extension's code. The same day, one session in VS Code's Chat view and
one in a terminal were watched live on macOS; what that showed is under
*Live observation*. As with the other tools:
undocumented internals, parse defensively, an unreadable field is "unknown".

All examples use the invented project `webshop`. No value here was copied from
a real session.

## Versions looked at

| What | Version | How |
| --- | --- | --- |
| VS Code with Copilot built in | 1.146.0; `resources/app/extensions/copilot` is GitHub Copilot Chat 0.74.0, which bundles `node_modules/@github/copilot` (the agent SDK, with a native module per platform) | read `package.json`, grepped the bundles and the native module for strings |
| The agent that wrote the sessions | `copilotVersion` `1.0.108-0`, `producer` `copilot-agent`, `client_name` `vscode-agent-host` | read keys, types and enum-like values of two sessions written by VS Code's Chat view on 2026-11-12 |
| Copilot CLI as a separate install (Windows) | not installed (`copilot` on PATH is VS Code's shim, which says so) | — |
| Live, VS Code Chat view (macOS) | VS Code 1.146.0, Copilot Chat 0.74.0, session `copilotVersion` `1.0.108-0` | watched under a read-only file watcher |
| Live, terminal (macOS) | Copilot CLI 1.0.114 | watched under the same watcher |
| Old CLI (macOS, 2025) | 0.0.362 left a flat `session-state/<sessionId>.jsonl` | seen by name and size only; a shape to ignore |

## Home folder: `~/.copilot`

Seen: `ide/`, `session-state/`, `logs/`, `plugin-data/`, `installed-plugins/`,
`installed-plugins.lock`, `mcp-config.json`, `session-store.db` (SQLite, with
`-wal` and `-shm`). Whether an environment variable moves the folder was not
checked. Only `ide/` and `session-state/` are of interest; the database, the
logs and the MCP config are never read.

## Sessions: `session-state/<sessionId>/`

One folder per session, the id a UUID. Inside:

- `events.jsonl` — the session, one JSON object per line (below).
- `workspace.yaml` — `id`, `cwd`, `git_root`, `repository`, `host_type`
  (`github`), `branch`, `client_name`, `last_client_name`, `name`,
  `user_named`, `summary_count`, `fork_count`, `created_at`, `updated_at`.
  Plain `key: value` lines.
- `checkpoints/index.md`, `files/`, `research/`, `.workspace-fork.lock`
  (0 bytes), sometimes `session.db`. Not read.

`session-state/.session-operation-locks/<8 hex>.lock` holds many empty files
(115, dated over weeks, with only two sessions on disk): **not** a live signal.

The research note of 2026-11-12 said the old "Local" harness kept its sessions
under VS Code's `workspaceStorage/<hash>/chatSessions/*.jsonl` and flushes every
~60 s, and is removed in February 2027. Three such files from September 2026
exist here; they are to be ignored.

## `events.jsonl`

Each line: `{ type, data, id, timestamp, parentId }`, plus `agentId` on lines
written by a subagent. `timestamp` is ISO 8601. Types seen (two sessions, 979
lines), most frequent first:

`hook.start` / `hook.end` (176 each), `tool.execution_start` /
`tool.execution_complete` (88), `session.usage_record`, `assistant.turn_start`,
`assistant.turn_end`, `assistant.message` (75 each), `permission.requested` /
`permission.completed` (27), `user.message` (13), `session.usage_checkpoint`,
`session.model_change`, `session.task_complete`, `system.message`, the
`model.*` family (`turn_started`, `turn_ended`, `response`, `message`,
`messages_snapshot`, …), `session.binary_asset`, `instruction.update`,
`session.start`, `session.shutdown`, `session.permissions_changed`,
`subagent.started` / `selected` / `configured` / `completed`,
`session.mode_changed`, `external_tool.requested` / `completed`.

What the states would rest on (`data` fields):

- **`session.start`**: `sessionId`, `startTime`, `producer`, `copilotVersion`,
  `version` (1), `selectedModel`, `reasoningEffort`, `alreadyInUse` (boolean),
  `remoteSteerable`, `context.cwd`, `context.gitRoot`, `context.branch`,
  `context.headCommit`, `context.repository`, `context.hostType`.
- **`user.message`**: `content`, `delivery`, `interactionId`, `messageId`,
  `turnId`; `attachments[]` (`type` `file` / `selection`, `path`, `text`, …);
  `agentMode` (`interactive` / `autopilot`), `isAutopilotContinuation`.
- **`assistant.turn_start`** / **`assistant.turn_end`**: `turnId`,
  `interactionId`, `agentMode`; `parentToolCallId` on a subagent's turn.
- **`assistant.message`**: `content` (the text), `model`, `messageId`,
  `toolRequests[]` (`name`, `arguments`, `intentionSummary`), reasoning
  blocks.
- **`tool.execution_start`**: `toolCallId`, `toolName`, `toolTitle`,
  `arguments` (`command`, `description`, `path`, …), `turnId`, `model`;
  **`tool.execution_complete`**: `toolCallId`, `success`, `result.content`,
  `fileEdits[]`, `shellExecution.exitCode`, `error`.
- **`permission.requested`**: `permissionRequest.kind` (`shell`, `write`,
  `read`), `permissionRequest.commands` / `commandSegments[]`
  (`fullCommandText`, `workingDirectory`, …), `permissionMode`, `agentMode`,
  `ownerSessionId`, `assistedApprovalAssessment` (`status` `not-run`);
  **`permission.completed`**: `requestId`, `toolCallId`, `result.kind`
  (`approved`, `denied-interactively-by-user`, `cancelled` seen),
  `decisionSource` (`human_response`; absent on `cancelled`). The request is
  written before the answer, so unlike Codex, *Waiting for you* needs no hook.
- **`session.task_complete`**: `success`, `summary`.
- **`session.shutdown`**: `shutdownType` (`routine`), an accounting snapshot
  (tokens per model, files modified).
- **`session.usage_record`**: `usage.inputTokens`, `usage.cacheReadTokens`,
  `usage.cacheWriteTokens`, output and cost fields, `usage.model`.
- **`session.model_change`**: `previousModel`, `newModel`, `reasoningEffort`.
- **`subagent.started`**: `agentName`, `agentDisplayName`, `agentType`,
  `toolCallId`, `model`; **`subagent.completed`**: the same plus
  `durationMs`, `totalTokens`, `totalToolCalls`. A subagent's own lines carry
  `agentId` and `parentToolCallId`; there is no separate file.

## Live observation (macOS, 2026-11-18)

One Chat-view session and one terminal session, each with shell commands
approved and refused and a question put to the user. One run each: treat
timings as indicative. A file watcher polled every 100 ms and recorded names,
sizes, event types, times and enum-like fields only.

**Writing.** `events.jsonl` is appended as things happen, in small groups: lines
reached the disk about 10–300 ms after their own `timestamp`. A short command's
`tool.execution_start` and `tool.execution_complete` can land in one append.
The file does not exist until the first message. In the terminal the session
folder appeared about 9 minutes before it, and `session.start` was then written
with its old timestamp, so a line's age says nothing about the file's.

**Waiting on a permission.** `permission.requested` was on disk 54–87 s before
the answer in all four cases, with `permissionMode` `manual`. `ls` ran with no
request at all; `touch` and `rm` asked. A refusal differs by client:

| Client | Lines after the refusal |
| --- | --- |
| Chat view | `permission.completed` `denied-interactively-by-user`, then `tool.execution_complete` with `success: false`; the agent goes on |
| Terminal | `permission.completed` `cancelled`, `assistant.turn_end`, `abort`; the tool **never gets** a `tool.execution_complete` |

**Waiting on a question.** In the Chat view the agent called the tool `ask_user`:
`tool.execution_start` stayed open for 2 min 20 s with no permission lines, until
the answer. An `ask_user` just before it had failed at once. In the
terminal the agent asked in plain text: an `assistant.message` with no tool
requests, then `assistant.turn_end`.

**End of a turn.** `assistant.turn_end` also falls between the agent's own steps,
followed at once by `assistant.turn_start`. It means the user's turn only when
the last `assistant.message` had no `toolRequests` and no `turn_start` follows.
`session.task_complete` did not appear in either session.

**`turnId` is not unique.** It counts from `0` again after every `user.message`,
so it cannot pair lines across a session. `toolCallId` and `requestId` can.

## Live signal

The SDK registers an **in-use lock** when a session starts or resumes
(`registerSessionLock` → native `inUseLocksRegister(dir, pid)`,
`inUseLocksRelease`, `inUseLocksSweep`; `session.start.alreadyInUse` is its
result). In the session's folder: `inuse.<pid>.lock`, whose content is the pid,
and an empty `inuse.<pid>.hold`. A `sweep` removes locks of dead pids (not seen).

- **Terminal:** the pid is the CLI's. `session.shutdown` (`routine`) is written
  and both files go at the same moment.
- **Chat view:** the pid is a long-lived `copilot-runtime` shared by the
  window's sessions. After the session was closed in the UI there was no
  `session.shutdown`, and the lock and the process were still there. **A lock
  here does not mean the session is open.**
- **Empty sessions:** the Chat view also made folders holding a lock and no
  `events.jsonl`. One was deleted about 5 minutes later, another stayed. A
  session without `events.jsonl` is not a session to show.

`session-state/.session-operation-locks/<sessionId>.lock` is created per session
and was not removed when the session ended: still **not** a live signal.

`~/.copilot/ide/<id>.lock` is one JSON file per running VS Code window:
`{ socketPath, scheme, headers, pid, ideName, timestamp, workspaceFolders,
isTrusted }`. Together with `session.start.context.cwd` (or
`workspace.yaml`'s `cwd`) it could say which window a session belongs to; the
registry of Claude Code gives nothing like it.

## Opening a session

Tried in a real window (VS Code 1.146.0, macOS): `vscode.open` on
`copilotcli:/<sessionId>` opens a Chat-view session as a chat tab, loaded with its
history. The same call on `agent-host-copilotcli:/<sessionId>` fails with an error
tab (the agent host does not advertise the session). Nothing else was needed, so
the other commands were not tried.

`workbench.action.chat.openSessionWithPrompt.copilotcli` is **not** a way to open
one: it sends its prompt to the session.

To reach the Chat view (read in VS Code 1.147.0's workbench code; the result is
to be confirmed in a window). No command takes a session and shows it there.
`vscode.open` uses an editor registered with `singlePerResource`, so a session
that has a tab gets that tab back, in any group. `workbench.action.chat.openInSidebar`
("Move Chat into Side Bar") moves the chat tab in front to the Chat view and closes
it, unless the Chat view already showed that session, when the tab stays. To an
extension a chat tab is an empty `TabInputChat`: it does not say which session it
holds, so the card compares the tabs before and after opening.

**Never on a live session.** Seen on Windows (VS Code 1.147.0, 2026-11-18): with a
permission pending, this route left the session in progress with no confirmation
in the Chat view, and `permission.requested` unanswered. Switching sessions in the
Chat view's own list keeps the confirmation. The extension's content for an existing
session has no `activeResponseCallback`, which would explain it (read, not proven).
`workbench.panel.chat.view.copilot.focus` brings the view forward untouched.

The Chat view's list opens a session with `IChatWidgetService.openSession(resource,
ChatViewPaneTarget)` directly. "Move Chat into Side Bar" makes the same call from the
active chat editor, so the loss comes from the tab on the way, not from the target.
No command takes a session for that call: the agent host's link opener handles only
`agent-host-*` sessions, and `vscode:openChatSession` comes only from a protocol URL,
which asks for confirmation. `workbench.action.chat.pickAgentSession`, the picker in
the Chat view's title, opens its pick through the list's own path, so a live session
gets the Chat view and the picker; the user picks the session.

**By link, behind a setting.** `<product>://file/<folder or workspace file>?session=copilotcli:/<id>`
is the one route that opens a given session in the Chat view. The window's URL service
relays a link of the product's own scheme to the main process; `handleProtocolUrl`
takes the `session` parameter off, opens the path, which focuses the window that
already has it, and sends that window `vscode:openChatSession`, which calls
`openSession(resource, ChatViewPaneTarget)`. Before that, `shouldBlockOpenable` asks
the user to allow the link, unless `security.promptForLocalFileProtocolHandling` is
off; its "do not ask again" turns that setting off for every local link. So the route
is `agentRollcall.copilot.openByLink`, off by default. A path that no window has open
would open a new window, so the link names the workspace file, else the only folder,
and a window with neither keeps to the picker. Read from 1.147.0, not yet seen in a
window; that a pending confirmation survives it is expected from the shared call,
not proven.

## What the reader reports

As shapes it does not know (`src/sources/formatNotes.ts`): a file with known lines
but no `session.start` (`session-start`), three or more lines none of which is a
known type (`no-known-lines`), a `permission.completed` with a result word not
listed above (`permission-result`), and a `client_name` other than
`vscode-agent-host` and `github/cli` (`client-name`).

`usage.inputTokens` includes `cacheReadTokens` and `cacheWriteTokens`. The sum of
the `session.usage_record` lines matched the totals in `session.shutdown` exactly.
A `user.message` with a `source` (`memory` seen) was added by Copilot, not typed.

## Next step of the spike

Still open:

1. what ends a Chat-view session on disk, if anything (window closed, VS Code
   quit, runtime restarted), since closing it in the UI wrote nothing;
2. whether `ask_user` also appears in the terminal, and what a long-running
   command looks like between its start and its completion;
3. how the same session behaves on Windows, where the first notes came from.

Then the design (owner approval), the fixtures (invented values only, no
copy of a real line) and the reader. The reader joins the format notes
(`src/sources/formatNotes.ts`) like the other two.
