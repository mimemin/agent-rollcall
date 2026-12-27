# Claude Code internals Agent Rollcall reads

**These are undocumented internals.** Everything below was *observed* in the
versions named here, by reading files and the shipped code. It is not a
contract: any Claude Code update can rename, move or drop any of it. Parse
defensively. An unreadable field becomes "unknown", and an unrecognised file
degrades only its own card.

All examples use the invented project `webshop` in `C:\work\webshop`. No value
here was copied from a real session.

## Versions looked at

| What | Version | How |
| --- | --- | --- |
| Registry files of live sessions | Claude Code 2.1.319 | read: keys, types and enum values only |
| Transcripts and subagent meta files | Claude Code 2.1.319 / 2.1.322 | read: keys, types and enum values only |
| Task-list sample | Claude Code 2.1.322 (the native binary bundled with the official extension) | a throwaway print-mode session, see "Task list" |
| Official VS Code extension | `anthropic.claude-code` 2.1.322 (`win32-x64`) | read `package.json` and `extension.js`; never ran it |

Observed on 2026-11-11, Windows 11.

## Registry: `<claudeHome>/sessions/<pid>.json`

There is one small JSON file per Claude Code process. Verified fields:

| Field | Type | Observed values / notes |
| --- | --- | --- |
| `pid` | number | the process id; also the file name |
| `sessionId` | string | UUID; names the transcript file |
| `cwd` | string | working folder |
| `startedAt` | number | epoch ms |
| `procStart` | string | process start marker (opaque) |
| `version` | string | e.g. `2.1.319` |
| `kind` | string | `interactive` |
| `entrypoint` | string | `claude-vscode` for the official extension |
| `name` | string | the peer name, e.g. `webshop-01`; other sessions message it by this name |
| `status` | string | `busy` \| `idle` \| `waiting` (see below) |
| `waitingFor` | string | only while waiting; `"input needed"` (see below) |
| `statusUpdatedAt` | number | epoch ms |
| `updatedAt` | number | epoch ms |

Also present in 2.1.319, not used by Agent Rollcall: `peerProtocol` (number),
`peerFeatures` (object), `pidDomain` (string), `asksForConvertedSkills`
(boolean), `messagingSocketPath` (string), `nameSource` (string), `nameSince`
(number), `bridgeSessionId` (string). Key order varies between files.

Where the `status` values come from: `busy` and `idle` were present in the
registry files read for this note on 2026-11-11. `waiting` with `waitingFor:
"input needed"` was not present in those files. It comes from one earlier
observation recorded in the design spec (§7), made on the same day: a session
reported `waiting` / `input needed` and returned to `idle` after the user
answered. No other `waitingFor` value has been seen.

The official extension reads the same folder as its "live registry":
`<CLAUDE_CONFIG_DIR, else ~/.claude>/sessions` (read from its code). It treats
a record as live when the pid runs and a process start token matches; how it
reads that token was not traced.

Files of exited processes can linger, so check that the pid is alive. The
sibling `<pid>.<hash>.key` files are secrets: never open them.

Agent Rollcall's liveness check is weaker than the official extension's: it
only asks whether some process holds the pid (`process.kill(pid, 0)`, EPERM
counted as alive) and does not compare `procStart`. So a lingering file whose
pid the OS has since given to an unrelated program still shows as live. Telling
the two apart needs the process start time, which Node gives only through a
spawned shell, and the extension spawns none; the false positive is accepted.

## Transcript: `<claudeHome>/projects/<folder-slug>/<sessionId>.jsonl`

- **Folder slug.** Every character of the working folder outside
  `[A-Za-z0-9-]` becomes `-`, so `C:\work\webshop` → `C--work-webshop`, and a
  `.` in a folder name becomes `-` too. Long paths and non-ASCII characters
  were not checked.
- **One JSON object per line.** Each entry has a `type`. Entry types seen in
  2.1.322: `ai-title`, `session-owner`, `queue-operation`, `attachment`,
  `user`, `assistant`, `system`, `file-history-snapshot`, `last-prompt`,
  `tools-used`, `cost-state`, `atis-latch`, `api-request`,
  `api-request-shape`, `api-request-blob`. Unknown types must be skipped.
- **`api-request-blob` repeats conversation content.** Its `message.content`
  can carry copies of `tool_use` blocks that were already written as
  `assistant` entries. Read activity, tokens and tasks from `assistant` and
  `user` entries only.

### `ai-title`

`{ type, aiTitle: string, sessionId }`. It is written several times in one
session; the last one wins.

### `assistant`

Verified:

- One API response is written as **several `assistant` entries, one per
  content block** (`thinking`, `text`, `tool_use`, …). They share
  `message.id` and carry an **identical `message.usage`**. Token sums must
  count each `message.id` once.
- `message.model` (string), `message.stop_reason`: `end_turn` or `tool_use`.
  Every block entry of one response carries that response's stop reason.
- **The model in use** (checked 2026-11-25 over 145 transcripts). An answer
  Claude Code made up itself (an API error, an interrupted turn) has
  `message.model` `<synthetic>` and no `effort`: 106 such entries, not a model.
  `api-request` entries, written as each request is sent, carry `params.model`
  and `params.output_config.effort`; the first answer comes 8.6 s later on
  average, much later after a long think. `/model` leaves an `attachment` of
  type `model` (`identity.modelId`) with the next prompt. The reader takes
  the model and effort of the latest of these three, so a switch shows at the
  next request. One transcript stopped writing `api-request` for a while: an
  old request does not win over a later answer. Nothing is written at the
  moment of the switch itself.
- `message.usage`: `input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens` (numbers). 2.1.322
  also writes `output_tokens_details`, `server_tool_use`, `service_tier`,
  `cache_creation`, `inference_geo`, `iterations`, `speed`, `fallback_credit`.
- `message.content[]` blocks: `{ type: 'text', text }`,
  `{ type: 'tool_use', id, name, input }`, `{ type: 'thinking', … }`.
- Entry-level `effort` (string, e.g. `high`), `gitBranch`, `cwd`,
  `timestamp` (ISO 8601 string), `sessionId`, `version`, `uuid`,
  `parentUuid`, `isSidechain`, `entrypoint`.

### `user`

`message.content` is either a string (a typed prompt) or an array that holds
`{ type: 'tool_result', tool_use_id, content, is_error? }` blocks. Entry level:
`gitBranch`, `cwd`, `timestamp`, `permissionMode` (seen `auto`), `entrypoint`,
`version`. An entry that answers a tool call also carries `toolUseResult`, a
structured copy of the result whose shape depends on the tool.

`isMeta: true` was observed on some `user` entries on 2026-11-11. Its meaning
("injected by Claude Code, not typed by the user") is *inferred*, not verified;
like any `user` entry that is more than tool results, it ends a finished turn
(so a busy session woken by one reads *Working*, not *Waiting on background
work*).

### `worktree-state` and `relocated` (2.1.325)

Observed on 2026-11-17 in one session of the official extension that entered
an existing git worktree, left it and entered another (keys and folder paths
only were read).

- **`worktree-state`**: `{ type, sessionId, worktreeSession }`.
  `worktreeSession` is `null` once the session has left the worktree, else an
  object with `originalCwd`, `preEnterOriginalCwd`, `worktreePath`,
  `worktreeName`, `worktreeBranch`, `sessionId`, `enteredExisting` (boolean)
  and `extensionRoot`. In the sample `originalCwd`, `preEnterOriginalCwd` and
  `extensionRoot` were all the folder the session was started in. The entry
  is written again many times (46 entries for three changes); the last one
  is the state.
- **`relocated`**: `{ type, sessionId, relocatedCwd }`, written next to it
  with the new working folder.
- **What moves with the session.** The registry's `cwd` becomes the worktree
  folder, later entries carry it as their `cwd`, and the transcript file
  itself was found in the worktree folder's project folder
  (`projects/<slug of the worktree path>/`). The session id stays, and the
  session stays in the VS Code window that started it.

Not checked: a worktree Claude Code creates itself (`enteredExisting: false`),
and what the three folder fields hold when a session goes from one worktree
straight into another.

### Background commands

Read in 2.1.322 transcripts on 2026-11-12, over about 230 background commands:

- A command goes to the background when its `Bash` or `PowerShell` call has
  `input.run_in_background: true`. `input.description` is the session's own
  short description of the command.
- The call is answered at once. The `tool_result` text reads `Command running
  in background with ID: <id>. …`, and the entry's `toolUseResult` carries
  `backgroundTaskId` (string) beside `stdout`, `stderr` and `interrupted`.
- When the command ends, a `queue-operation` entry with `operation: "enqueue"`
  is written. Its `content` is a string:

  ```text
  <task-notification>
  <task-id>…</task-id>
  <tool-use-id>…</tool-use-id>
  <output-file>…</output-file>
  <status>completed</status>
  <summary>Background command "…" completed (exit code 0)</summary>
  </task-notification>
  ```

  `tool-use-id` is the id of the call that started the command. Status words
  seen for commands: `completed`, `failed`, `stopped`; `killed` was seen for
  other background work. The summary is free text and quotes the command line.
- The same text is delivered to the session afterwards: as a `user` entry whose
  `message.content` is that string (it starts a turn), or as an `attachment`
  entry of type `queued_command` when the session was in the middle of a turn.
  A `queue-operation` with `operation: "remove"` follows.
- Subagents and monitors report through the same notification. A monitor event
  carries no `<status>`.
- A command the session stops itself, with the `TaskStop` tool (`input.task_id`
  is the background task id), sends **no** notification. The answer to that
  call has `toolUseResult: { message, task_id, task_type, command }`; a stop of
  a task that no longer runs is answered with an error instead.

**Ends without a notification** (read on 2026-12-28 in 2.1.322 to 2.1.358
transcripts, over about 1,310 background commands, 25 of which never got the
notification above). A command stopped from the task list, a monitor that timed
out and a command cut off with its process leave no entry when they end. Two
later entries say so:

- A new process that finds such commands writes one notification for all of
  them: a `<task-id>` tag for each, then `<task-id>__orphan_summary__:shell</task-id>`,
  `<status>stopped</status>`, a summary and a note (*"No completion record was
  found for them in the previous session. …"*), and **no `tool-use-id`**. Agent
  Rollcall ends the commands whose task ids it lists as stopped.
- After a compaction (a `system` entry with `subtype: "compact_boundary"`), and
  before the next answer, one `attachment` entry of type `task_status` is
  written per piece of background work: `taskId`, `taskType` (`local_bash`,
  `local_agent`), `description`, `status` (`running`; `completed` was seen for
  subagents) and, for a command, `shell.toolUseId`. All 182 such entries
  followed a compaction. Of the commands that ran across a compaction and ended
  with a notification later, all 129 were on the list; of those that never got
  one, 31 were not on it and 10 were (still running). So Agent Rollcall drops a
  command that ran when a compaction began and is not listed by the next
  answer, and reads a listed status other than `running` as the end.

A command that ends this way in a session that neither compacts nor restarts
afterwards stays "running": nothing in the transcript says otherwise.

*Inferred*, not verified: that a `backgroundTaskId` on a call without
`run_in_background` means a foreground command moved to the background while it
ran; and that a command does not outlive the process that started it (no
notification was found for commands cut off by a window reload, so Agent
Rollcall drops a command still running from before the process's `startedAt`).

### Subagents

`<sessionId>/subagents/agent-<id>.jsonl` holds the subagent's own transcript, in
the same entry format. `agent-<id>.meta.json` sits beside it. Verified:

- `finished: true` when the subagent is done;
- `requestShape: "background"` for a background run (`"foreground"`
  otherwise).

Also seen: `agentType`, `description`, `model`, `pickedEffortModel` (strings),
`toolUseId` (string, the parent's `tool_use` id), `spawnDepth` (number),
`requestNonInteractive`, `isBuiltIn`, `launchedWithDefaults` (booleans). In
the files observed, an unfinished subagent's meta file has **no `finished`
key at all**, not `finished: false`. A missing key therefore means "not
finished". The test helper (`test/helpers/claudeHome.ts`) writes running
subagents the same way.

**`finished` is not the end of the work** (observed on 2026-11-18 in 2.1.325, over
about 1,130 subagent notifications and 211 `SendMessage` answers). A subagent
that ends its turn gets `finished: true`, also when a background command it
started runs on; that command wakes it again later. The parent's transcript
says which case it is. Each stop queues a `<task-notification>` whose `task-id`
is the subagent id, with the fields in this order: `task-id`, `tool-use-id`
(not always), `output-file`, `status`, `summary`, `note`, `result`, `usage`.
The `note` is a fixed sentence:

- *"This agent stopped with background work of its own still running. It may
  resume on its own when that work completes or reports, and the same task-id
  notifies again if it does; the result below may be interim."*
- *"A task-notification fires each time this agent stops with no live background
  children of its own. …"*

A `SendMessage` that wakes a subagent is answered with `toolUseResult:
{ success, message, resumedAgentId, revivedAgentId, … }`, and the woken subagent
notifies again when it stops. So Agent Rollcall holds a subagent as at work from
the first note or that answer until a queued notification without the first
note, or a `TaskStop` naming it. It reads the `queue-operation` copy only: the
delivered `user` copy can come after a newer notification was queued. If the
sentence changes, the session falls back to what the meta files say. A
subagent's own transcript has no `toolUseResult`, and the end of its commands is
not reliably in that file, which is why its commands are not read from there.

The reader reports, as a shape it does not know (`formatNotes.ts`): a note that
is none of the three sentences above (`agent-note`), a `run_in_background`
call whose single, non-error answer has a `toolUseResult` without
`backgroundTaskId` (`background-start`; all 205 such calls in the owner's
main transcripts carried one, and a subagent's own transcript carries no
`toolUseResult` at all, so it says nothing), a registry `status` outside
`busy` / `idle` / `waiting`
(`registry-status`) and a `worktree-state` whose `worktreeSession` is neither
null nor an object with a string `originalCwd` (`worktree-state`).

A foreground subagent runs inside its parent's turn, so it cannot be running
while the parent's registry status is not `busy`: one whose meta still lacks
`finished` then was interrupted. Agent Rollcall therefore counts only
`requestShape: "background"` subagents for a session that is not busy, and
every unfinished one while it is busy (*inferred* from the run shapes, not
verified against an interrupted run).

## Task list

### Is there a task tool? Usually not, in 2.1.322

The shipped code turns the todo/task tools on by default **only for a fixed
list of older main-loop models**: Claude 3 Opus/Sonnet/Haiku, 3.5 Sonnet/Haiku,
3.7 Sonnet, Opus 4.0/4.1/4.5/4.6/4.7, Sonnet 4.0/4.5/4.6 and Haiku 4.5
(matched by canonical model id). They are also on when
the model is unknown or an application inference profile, in some job or
background modes, when `CLAUDE_CODE_ENABLE_TODO_TOOLS=true`, or when the host
opts in through a launch option. For any newer model a session has **no task
tool unless the user opts in**.

When the tools are on, `CLAUDE_CODE_ENABLE_TASKS` picks the family: unset or
true gives **`TaskCreate` / `TaskUpdate`** (plus `TaskList` / `TaskGet`);
false gives the older **`TodoWrite`**.

None of the transcripts on the machine examined contains a single
`TodoWrite` or `Task*` `tool_use` block. Agent Rollcall must treat "no task
list" as the normal case.

### How the sample was captured

The agent doing this task had no task tool of its own. It ran the bundled
2.1.322 binary three times in print mode (`-p`), each time from a new empty
folder under the system temp directory, asking it to create three tasks and
complete the first. The first attempt inherited `CLAUDE_CODE_ENABLE_TASKS=0` from the
agent's environment and had no task tool. A second attempt without that
variable had none either, because the model was not on the list above. The
third attempt set `CLAUDE_CODE_ENABLE_TODO_TOOLS=true` and produced the
sample below. It is a **main-session** transcript. Its `entrypoint` read
`claude-vscode` because the variable was inherited from the environment.

### `TaskCreate` / `TaskUpdate` (observed)

One `tool_use` per task, each in its own API response:

```jsonc
// assistant entry, message.content[0]
{ "type": "tool_use", "id": "toolu_…", "name": "TaskCreate",
  "input": { "subject": "Validate the order form", "description": "Validate the order form" } }
// user entry answering it
{ "type": "tool_result", "tool_use_id": "toolu_…",
  "content": "Task #1 created successfully: Validate the order form" }
// …and the same entry's toolUseResult
{ "task": { "id": "1", "subject": "Validate the order form", "description": "Validate the order form" } }
```

```jsonc
{ "type": "tool_use", "id": "toolu_…", "name": "TaskUpdate",
  "input": { "taskId": "1", "status": "completed" } }
// tool_result content: "Updated task #1 status"
// toolUseResult:
{ "success": true, "taskId": "1", "updatedFields": ["status"],
  "statusChange": { "from": "pending", "to": "completed" } }
```

- **Ids.** The `TaskCreate` input carries no id. The id is assigned by Claude
  Code and appears only in the result: in the text (`Task #<id> created
  successfully`) and in `toolUseResult.task.id`. Ids were the strings `"1"`,
  `"2"`, `"3"`, in creation order.
- **Status.** A new task is `pending`. `TaskUpdate` changes it with
  `status`: `pending` | `in_progress` | `completed` | `deleted`. `deleted`
  removes the task. `TaskUpdate` may also change `subject` and `activeForm`.
- **Input fields.** Seen: `subject`, `description` (strings). The shipped
  code also reads an optional `activeForm` (the present-tense label shown
  while a task is in progress), and `TaskUpdate` accepts dependency fields
  (`addBlocks`, `addBlockedBy`).
- **How Claude Code itself rebuilds the list** (read from the shipped code,
  not observed): it walks top-level `assistant` entries. A `TaskCreate` stays
  pending until its `tool_result` text matches `^Task #(\S+) created
  successfully`, and an error result drops it. A `TaskUpdate` merges into the
  task with that id. The current list is all known tasks plus pending
  creates.
- **On-disk store** (observed): the same tasks were also written as
  `<claudeHome>/tasks/<sessionId>/<id>.json`
  (`{ id, subject, description, status, blocks: [], blockedBy: [] }`) beside a
  `.lock` file. The folder name is the session id unless
  `CLAUDE_CODE_TASK_LIST_ID` or a team setting overrides it, and the code can
  reset (empty) a list. Agent Rollcall reads the transcript, not this store.

### `TodoWrite` (from the shipped code only, not observed)

```jsonc
{ "name": "TodoWrite",
  "input": { "todos": [ { "content": "Validate the order form", "status": "in_progress",
                          "activeForm": "Validating the order form" } ] } }
```

Each call sends the **whole list**. `status` is `pending` | `in_progress` |
`completed`. The last top-level `TodoWrite` call is the current list. Items
carry no ids.

## Opening a session (official extension 2.1.322)

Read from `package.json` and the minified `extension.js`. It was never run.

- **`claude-vscode.editor.open`** ("Open in New Tab") takes positional
  arguments `(sessionId?, prompt?, viewColumn?, group?, fullEditor?,
  options?)`. Of these, `options.programmatic` is `true` or
  `"honor-preferred-location"`; with the latter, the session may open in the
  sidebar when that is the preferred location and no panel holds the
  session. The meaning of `group` is inferred from a variable name
  (`pendingGroupByPanel`): it is used only when there is no session id.
- **Existing tab.** The code keeps a map from session id to its webview
  panel. If that map holds the session, it calls `panel.reveal()` and
  returns, so the existing tab is focused and no second tab is opened. If a
  `prompt` was also passed, it shows "Session is already open. Your prompt
  was not applied — enter it manually." If a sidebar view holds the session,
  the sidebar is shown. If a remembered (restored) tab is known, that tab is
  revived. A new panel is created only otherwise. *Directly visible in code;
  that `reveal()` really brings the tab to the front in every layout can
  only be confirmed at runtime.*
- **The map is per window** (*inference*: it is an in-memory field of the
  extension instance, and each VS Code window runs its own extension host).
  A session that is open in another VS Code window, or in a terminal CLI,
  is not in it, so `editor.open(sessionId)` for that session takes the
  "new panel" branch.
- **What a new panel does with a known session id.** The id goes into the
  new webview as its initial session. Before opening it, the panel asks the
  live registry whether another live Claude process holds that session id.
  If one does, it logs "Session … is still open in another Claude process;
  waiting for the user before opening it", sends the webview a status
  message with `sessionHeldElsewhere: true`, and waits for the user's
  answer. A refusal opens nothing. Acceptance opens the session in this
  panel. *Inference:* the panel then runs its own CLI process on that
  session; the code that builds the CLI arguments adds `--resume <id>`
  (and `--fork-session` only when a fork is requested), but the link from
  the panel's initial session to those arguments was not traced. The text
  of the question the user sees was not found.

### Where a session opens, and the preferred location

Read in the 2.1.322 code, and the first point seen at runtime by the project owner:

- Called with a session id and no `options`, `claude-vscode.editor.open` targets an editor tab. A session
  held by a tab is revealed, one held by the side bar is shown there, and any other one gets a **new editor
  tab**, also when the user keeps Claude Code in the side bar. After creating or revealing a tab it sets
  `claudeCode.preferredLocation` to `panel` (not when the session was shown in the side bar).
- Called with `options.programmatic === 'honor-preferred-location'`, it opens the session in the side bar
  when `claudeCode.preferredLocation` is `sidebar` and no tab holds the session; otherwise it takes the
  editor-tab path above. It never changes the setting, and does not move the focus into the input box.
  The official session list opens its rows this way.
- `claude-vscode.sidebar.open` takes no session id: it sets the preferred location to `sidebar` and focuses
  the side bar view.

### After a window reload

A reload ends every session process, so every registry entry of the window's sessions goes with it. The
official extension restores its session tabs, and starts a restored session (which writes a registry entry
again, under the same session id) only when its tab is first shown. Seen by the project owner in 2.1.322; not
documented. Its setting `claudeCode.continueAfterReload` (default on) makes a restored session continue the
step the reload interrupted.

### When the jump must not be attempted

Opening a session that is still live in another process can start a second
Claude Code process on the same session, or at best puts a "still open
elsewhere" question in front of the user in the wrong window. So Agent
Rollcall calls `claude-vscode.editor.open(sessionId)` **only** for a session
whose registry `entrypoint` is `claude-vscode` **and** whose folder lies inside
a workspace folder of the current window. That folder is the one the session
was started in: the registry `cwd`, or, while the session is in a git
worktree, the `originalCwd` of its latest `worktree-state` entry (the registry
`cwd` is then the worktree, usually outside the window's folders, although the
session still runs in that window). It does not attempt the jump:

- for a live pid whose registry entry belongs to another VS Code window
  (that folder is outside this window's workspace folders);
- for a session with any other `entrypoint` (a terminal CLI, an SDK host,
  …).

The workspace-folder test is a stand-in: the registry records no window id,
so a session in a second window opened on the same folder still passes it.
In that case the extension's own `sessionHeldElsewhere` question is the last
guard.
- **`claude-vscode.primaryEditor.open`** takes `(sessionId?, prompt?)` and
  opens in the primary editor area through the same path.
- **URI handler.** `vscode://anthropic.claude-code/open?session=<id>&prompt=<text>`
  calls `claude-vscode.primaryEditor.open`. A session id containing `/`, `\`,
  `..` or a NUL is ignored. The handler also serves `/install-plugin`.
- **`viewType`** of a session tab: `claudeVSCodePanel` (also an activation
  event, `onWebviewPanel:claudeVSCodePanel`). The extension's sidebar views
  are `claudeVSCodeSidebar`, `claudeVSCodeSidebarSecondary` and
  `claudeVSCodeSessionsList`.
- **Tab title.** At creation the title is the session's title from the
  extension's own session list or session state, cut to 25 characters
  (24 + `…`), or `Claude Code` when there is none. Later the webview sends a
  `rename_tab` request and the title becomes that text, cut to 200 code
  points. *Inference:* the session title is the transcript's `aiTitle` or a
  name the user gave; the code that fills the session list was not traced.

## The side panel's session

Found on 2026-11-19 (official extension 2.1.3xx, VS Code 1.147.0, Windows). The
extension keeps a session's process alive after the side panel has moved on to
another one: one window had six sessions alive at once. So which session the panel
shows cannot be told from the registry.

The panel's webview keeps its own state with `setState`: a JSON text with
`isFullEditor`, `sessionID` and `sessionUpdatedAt`. VS Code stores it in the
window's `state.vscdb` under `memento/webviewView.claudeVSCodeSidebar` and
`memento/webviewView.claudeVSCodeSidebarSecondary`, as `webviewState`, about once a
minute. Agent Rollcall reads `sessionID` from there for its "Open here" mark
(`docs/design/open-here.md`).

## Not verified

- Whether `panel.reveal()` focuses the existing tab in every layout (split
  groups). This needs a runtime check.
- What `editor.open(sessionId)` really does at runtime for a session that is
  live in another VS Code window or in a terminal CLI. The code shows a
  `sessionHeldElsewhere` question first; that accepting it starts a second
  CLI process with `--resume` is inferred, not traced and not run.
- That the session-to-panel map is per window (inferred from the code's
  structure).
- The `TodoWrite` transcript shape: read from code, never observed.
- Task tools inside a subagent transcript, and whether `TaskList`/`TaskGet`
  results matter for the list.
- How the extension's session list gets a title (the `aiTitle` link is
  inferred).
- Four registry entries without any transcript (from the design, §7): cause
  unknown.
- Telling a reused pid from the original process without spawning a shell.
- That Claude Code itself writes to `CLAUDE_CONFIG_DIR` when it is set. The
  official extension reads its registry there, but no session with a
  non-default Claude home was observed.
- The slug of very long folder paths, and of non-ASCII characters in the
  folder path.
- `waitingFor` values other than `"input needed"`. Registry `status:
  "waiting"` was not present in the files read for this note; it comes from
  the one observation in the design spec (§7).
