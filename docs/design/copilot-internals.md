# GitHub Copilot internals — spike notes (draft)

**Draft, not yet live-verified.** Everything below was read on 2026-11-18 from the
files two finished Copilot sessions left on a Windows 11 machine, and from the
built-in Copilot extension's code; no session was watched while it ran. The
next step of the spike (a real Copilot CLI session under a file watcher) is
listed at the end. As with the other tools: undocumented internals, parse
defensively, an unreadable field is "unknown".

All examples use the invented project `webshop`. No value here was copied from
a real session.

## Versions looked at

| What | Version | How |
| --- | --- | --- |
| VS Code with Copilot built in | 1.146.0; `resources/app/extensions/copilot` is GitHub Copilot Chat 0.74.0, which bundles `node_modules/@github/copilot` (the agent SDK, with a native module per platform) | read `package.json`, grepped the bundles and the native module for strings |
| The agent that wrote the sessions | `copilotVersion` `1.0.108-0`, `producer` `copilot-agent`, `client_name` `vscode-agent-host` | read keys, types and enum-like values of two sessions written by VS Code's Chat view on 2026-11-12 |
| Copilot CLI as a separate install | not installed (`copilot` on PATH is VS Code's shim, which says so) | — |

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
  (`approved` seen; other words expected), `decisionSource`. **This is on
  disk**: unlike Codex, *Waiting for you* looks possible without a hook, if a
  live session writes the request before the answer (to verify).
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

## Live signal (to verify)

The SDK registers an **in-use lock** when a session starts or resumes
(`registerSessionLock` → native `inUseLocksRegister(dir, pid)`,
`inUseLocksRelease`, `inUseLocksSweep`; `session.start.alreadyInUse` is its
result) and releases it at shutdown. The file name was not seen; the native
module holds the string `inuse.`, so a name such as `inuse.<pid>.lock` in the
session's folder is the guess. A `sweep` removes locks of dead pids.

`~/.copilot/ide/<id>.lock` is one JSON file per running VS Code window:
`{ socketPath, scheme, headers, pid, ideName, timestamp, workspaceFolders,
isTrusted }`. Together with `session.start.context.cwd` (or
`workspace.yaml`'s `cwd`) it could say which window a session belongs to; the
registry of Claude Code gives nothing like it.

## Opening a session (not verified)

The built-in extension contributes chat session types `copilotcli` ("Copilot
CLI") and `copilot-cloud-agent`, and commands such as
`github.copilot.cli.sessions.resumeInTerminal`, `github.copilot.cli.newSession`
and `github.copilot.cli.openInCopilotCLI`; it opens a session with
`workbench.action.chat.openSessionWithPrompt.copilotcli` and a `resource`
URI of scheme `copilotcli`. Which of these focuses an existing Chat-view
session, and whether the resource can be built from a session id alone, needs
a runtime check.

## Next step of the spike

One real Copilot CLI session in VS Code's Chat view (type "Copilot CLI"; the
setting `github.copilot.chat.backgroundAgent.enabled` gates it), under a
read-only watcher that records file names, sizes, event types and times only:

1. the in-use lock's name, when it appears and when it goes;
2. whether `events.jsonl` is written line by line as things happen, or flushed;
3. whether `permission.requested` is written before the user answers, and what
   `permission.completed.result.kind` reads on a refusal;
4. the gap between `assistant.turn_end` and the next `user.message`
   (*Your turn* / *Idle*), and what a question at the end of a message looks
   like;
5. the same for a session started from a terminal with `copilot`, once the
   CLI is installed.

Then the design (owner approval), the fixtures (invented values only, no
copy of a real line) and the reader. The reader joins the format notes
(`src/sources/formatNotes.ts`) like the other two.
