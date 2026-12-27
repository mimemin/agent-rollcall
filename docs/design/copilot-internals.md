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
| Session files of Copilot CLI (Windows) | `copilotVersion` 1.0.121 to 1.0.125 | counted `result.kind` and `client_name` values with `npm run check:formats` and a script of the same kind on 2026-12-27 |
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
  (`approved`, `denied-interactively-by-user`, `cancelled`,
  `denied-no-approval-rule-and-could-not-request-from-user` seen),
  `decisionSource` (`human_response`; absent on `cancelled`). The request is
  written before the answer, so unlike Codex, *Waiting for you* needs no hook.
- **`session.task_complete`**: `success`, `summary`.
- **`session.shutdown`**: `shutdownType` (`routine`), an accounting snapshot
  (tokens per model, files modified).
- **`session.usage_record`**: `usage.inputTokens`, `usage.cacheReadTokens`,
  `usage.cacheWriteTokens`, output and cost fields, `usage.model`.
- **`session.model_change`**: `previousModel`, `newModel`, `reasoningEffort`,
  `source` (`sdk` for the user's pick in the Chat view, `startup`, `agent`).
  A subagent's own model is written into its parent's file with `agentId` and
  `source` `agent` (24 of 64 on 2026-11-25), and is not the session's.
  `reasoningEffort` is `null` for a model that takes none.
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
| Terminal, with nobody to ask | `permission.completed` `denied-no-approval-rule-and-could-not-request-from-user`, then `tool.execution_complete` with `success: false`; the agent goes on |

The last row is from files, not watched live: 315 such lines of Copilot 1.0.121
to 1.0.125 on Windows, read on 2026-12-27, all in `github/cli` sessions, all
after a `permission.requested` of kind `shell` with the same `requestId`, all
but one followed by the tool's `tool.execution_complete`. The line also carries
`decisionSource`, which is not read. That these are runs started without a
terminal to answer in is inferred from the word itself.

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
- **Chat view, Windows (VS Code 1.147.0, 2026-11-19):** the session stays held
  while its chat is on screen. Once the user has left the chat, `session.shutdown`
  (`routine`) follows the end of the turn by about 10 to 16 seconds, and the lock
  goes with it. So an answer that comes after the user walked away is followed at
  once by the end of the session. Opening the chat again resumes it.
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

## A session the window took down

Each window remembers the sessions it had live and could open (ids and times only, in its workspace storage). One
that no process holds when the window runs again gets a closed card that reads *Interrupted* when its turn was cut
off: still open when its process went, or ended by a `session.shutdown` that came while the turn was open (the
reader notes that as `shutMidTurn`). A turn closed by its answer or by `abort` does not count, nor does a Chat
view turn whose last line was 30 minutes or more before the window last saw the session live: the card had
settled to *Idle* by then. Whether a reload of VS Code writes `session.shutdown` into a running Chat view
session is not verified; both cases are read as cut off.

## Opening a session

**Two ids, two kinds of session.** A Chat view session (`client_name:
vscode-agent-host`) runs in VS Code's agent host, under an id the host gives it. In
VS Code it is `agent-host-copilotcli:/<hostId>`. The folder under `session-state` is
named with another id, the Copilot runtime's. `copilotcli:/<id on disk>` is not that
session: it is the address of the Copilot Chat extension's own "Copilot CLI" session
type, which loads the same files as a second chat and attaches a second client to
the runtime. Seen on Windows (VS Code 1.147.0, 2026-11-18/19): the copy shows the
history, a title that starts "Copilot CLI", never the confirmation the real session
is waiting on, and the session folder holds two `inuse.*.lock` files while it is
open. Builds 0.5.0 to 0.5.5 opened that copy. The macOS note of 2026-11-18, that
`agent-host-copilotcli:/<id>` fails, used the id on disk, which the host does not
know.

**Where VS Code keeps the pair.** `User/globalStorage/agent-host.db` (SQLite, WAL),
beside the extensions' storage folders, in the default profile. Table `chats_v2`,
one row per chat: `owner_session_uri` is `copilotcli:/<hostId>`, and
`provider_data` is JSON with `sdkSessionId`, the id on disk. On this machine every
session with a `workspace.yaml` had exactly one row. A subagent's chat has no
`sdkSessionId`. The table is VS Code's own, undocumented and versioned by its name;
`npm run check:formats` fails when it is not in this shape.

**The link VS Code's own opener takes.** `agent-host-session://<provider>/<hostId>`,
here `agent-host-session://copilotcli/<hostId>` ("Copy Link" on a chat tab makes the
same). An opener registered with the opener service resolves it to
`agent-host-copilotcli:/<hostId>` and calls `IChatWidgetService.openSession(resource,
ChatViewPaneTarget, { revealIfOpened: true })`: the chat tab the session has, else
the Chat view, which is the call the Chat view's own list makes. `vscode.open` with
the link and **no options** goes to the opener service; with a column or options it
goes to the editor service and the opener is never asked. `vscode.env.openExternal`
would reach it too, but hands a link nothing took to the operating system. Read from
1.147.0's workbench code; the lookup was run against the real database under VS
Code's Node (24.22, `node:sqlite` built in).

**Reading it without a trace.** A plain read-only open of a write-ahead database
that no process holds creates its `-wal` and `-shm` files and leaves them (seen with
`node:sqlite` on Node 22.23 and 24.22). So the database is opened as it is only
while both files are there, which is while VS Code holds it and the newest rows sit
in them. Otherwise it is opened as `immutable`, which takes no lock and creates
nothing; the file alone is then the whole database.

**So the card** reads the row at each click, read only, and opens the link. With no
row (no database, another shape, a Node without SQLite, a chat VS Code has deleted,
`tombstoned = 1`) it brings the Chat view forward (`workbench.panel.chat.view.copilot.focus`)
and opens the session picker of its title (`workbench.action.chat.pickAgentSession`),
whose pick goes through the list's own path. It never opens `copilotcli:/<id>`.

**Routes that are not it.** `workbench.action.chat.openSessionWithPrompt.copilotcli`
sends its prompt to the session. `workbench.action.chat.openInSidebar` moves the chat
tab in front to the Chat view. A protocol link `<product>://file/<folder>?session=
<resource>` reaches `openSession` too, after VS Code's confirmation for local links
(`security.promptForLocalFileProtocolHandling`); with `copilotCliSession=<id on
disk>` it asks the agent host to import the session. To an extension a chat tab is
an empty `TabInputChat`, which does not say what it holds.

## Read marks

`chats_v2` in VS Code's `agent-host.db` (see "Opening a session") also carries
`is_read`, `archived` and `tombstoned`, each 0 or 1. `is_read` is 0 for a chat whose
answer came while it was not on screen, and 1 once the user opened it. On
2026-11-19 it matched the unread dots of VS Code's session list exactly (2 of 8).

The reader uses it for one thing: a Chat view session that has ended (shut down,
or no running process holds its lock) stays listed while its chat is unread, not
archived and not deleted, with its turn closed and an answer to read. It reads
*Your turn* since that answer. When VS Code marks it read, or after the 12 hours,
it goes. Without the record, an ended session is not listed, as before. VS Code may
show a chat of any age and folder as unread, so an ended session whose
`events.jsonl` was last written more than 12 hours ago is not read at all.

The database is asked again only when it or its `-wal` file changed size or time,
on the pass where a held session was let go, and at least every 30 seconds.

## Titles

A Chat view session's `workspace.yaml` `name` is its first message, cut by Copilot
(checked 2026-11-25: 9 of 11 sessions, each name the start of the first message;
the other two had no name). The title VS Code shows in its session list is in the
agent host's `sessions_v2` table: `payload` is JSON, `data.summary` the title
and `data.titleSource` where it came from (`auto`, made from the conversation, on
every session seen; `user` and `agent` are the other values `session_chat_state`
allows). The row is the host session's (`session_uri` = `chats_v2.owner_session_uri`),
reached from the session on disk through its chat's `sdkSessionId`. A chat started
from another chat's tool call has `parent_chat` set and its own `metadata.data.summary`;
it is not a session and is left out. On 2026-11-25 every one of 8 Chat view sessions
on disk had a title there.

The card takes, in order: that title, the `name`, the first line of the first
message, the id's first 8 characters. A title is one line, cut at its end at 120
characters so it reads from its start. It is read with the unread marks, in the
same open of the database.

## The Chat view's session

The Chat view saves its state in the window's `state.vscdb` under
`memento/interactive-session-view-copilot`. Its `sessionResource` is the session
the view shows: `agent-host-copilotcli:/<hostId>` for a Copilot session, and
`agent-host-copilotcli:/untitled-<id>` for a new chat with nothing sent. The host id
leads to the session on disk through `chats_v2` (`owner_session_uri` to
`sdkSessionId`), the other way round from opening. VS Code writes the file about
once a minute. Agent Rollcall reads `sessionResource` and nothing else of that
value, which also holds the user's unsent text (`docs/design/open-here.md`).

## What the reader reports

As shapes it does not know (`src/sources/formatNotes.ts`): a file with known lines
but no `session.start` (`session-start`), three or more lines none of which is a
known type (`no-known-lines`), and a `permission.completed` with a result word
not listed above (`permission-result`).

A `client_name` other than `vscode-agent-host` and `github/cli` is not one of
them. Up to 0.8.1 it was reported as `client-name`. Seen on Windows on 2026-12-27
(Copilot 1.0.121 to 1.0.125): a program that runs the agent through its SDK writes
a name of its own there, with `producer` `copilot-agent` and the same lines as
the other two. Its sessions are not listed, as before: nothing is known about
where such a session can be opened. That any program may choose the name is
inferred from one such program; the name is not a closed list in any case.
`npm run check:formats` still counts the names under "client values".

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
