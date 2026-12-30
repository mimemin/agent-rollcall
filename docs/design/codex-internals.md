# Codex internals Agent Rollcall reads

**These are undocumented internals.** Everything below was *observed* in the
versions named here, by reading the files Codex writes. It is not a contract:
any Codex update can rename, move or drop any of it. Parse defensively. An
unreadable field becomes "unknown", and an unrecognised file degrades only its
own card.

All examples use the invented project `webshop` in `/Users/dev/webshop`. No
value here was copied from a real session.

## Versions looked at

| What | Version | How |
| --- | --- | --- |
| Codex CLI (terminal UI) | `codex-cli` 0.169.0, `aarch64-apple-darwin` | a few cheap real turns in a throwaway git repo |
| Codex VS Code extension | `openai.chatgpt` 26.1111.21308 (`darwin-arm64`), bundles its own `codex` | one real turn in this repository's window |

Observed on 2026-11-17, macOS 26.6 (Apple silicon), free ChatGPT account.
**Not yet observed on Windows**, the platform the extension is accepted on.

The reader reports, as a shape it does not know (`src/sources/formatNotes.ts`):
a session file with known lines but no `session_meta` (`session-meta`), and
one of three or more lines none of which is a known type (`no-known-lines`).

## Processes: who writes

Codex 0.169 no longer writes from the terminal process itself.

- The terminal UI (`codex`) starts, or reuses, a **background daemon**:
  `~/.codex/packages/app-server-daemon/releases/<version>/bin/codex app-server --listen unix:// … --managed-daemon`.
  The daemon writes the session file and holds the lock. It keeps running
  after the terminal UI exits.
- The VS Code extension runs **its own** `codex app-server` from its install
  folder; that process writes the extension's session files and holds their
  locks.

So "which process holds the lock" says nothing about which terminal a session
runs in, and a process list would not help either (and is ruled out anyway).

## Home folder

`$CODEX_HOME`, else `~/.codex`. Besides the files below it holds several
SQLite databases (`state_5.sqlite`, `logs_2.sqlite`, …), `auth.json`
(credentials: never opened), `config.toml`, sockets under `ipc/`. None of these
is read.

## Live signal: `thread-writer-locks/<threadId>.lock`

- An empty file, created when a thread is opened, **before** its session file
  exists (a thread with no message yet has a lock but no session file).
- Held open by the writing process (the daemon, or the extension's
  app-server).
- **Deleted when the thread is unloaded.** After the terminal UI exited, the
  daemon deleted the lock about a minute later (exit ≈ 20:12, lock gone
  20:13:29). A thread opened and abandoned without a message also lost its lock.
- `thread-writer-locks/.coordination.lock` is the daemon's own; it is not a
  thread.

So the answer to the design's first spike question is the second option: **the
lock file exists only while the session is loaded.** The reader lists the
folder; no lock probing is needed. Not verified: what a crash (the daemon
killed) leaves behind. Until it is, keep the design's fallback for a lock whose
session file is old: count it live only while its session file was written in
the last 12 hours.

`tui-thread-reference-capabilities/<threadId>` (empty files) stay after the
thread ends: not a live signal.

## Title: `session_index.jsonl`

One JSON line per thread, appended when Codex names the thread (a few seconds
into the first turn):

```json
{"id":"<threadId>","thread_name":"Fix the cart total","updated_at":"2026-11-17T16:46:31.43832Z"}
```

Written for the terminal UI and the extension alike. Use the last line for a
thread id. Until it appears, fall back to the start of the first user message.
The SQLite database is not needed.

## Session file: `sessions/YYYY/MM/DD/rollout-<local timestamp>-<threadId>.jsonl`

Created when the **first message is sent**, in the folder of the local date the
thread started. JSON lines; every line has `timestamp` (ISO, UTC), `type` and
`payload`.

### `session_meta` (line 1)

| Field | Observed | Use |
| --- | --- | --- |
| `id`, `session_id` | thread id (`session_id` differs on a thread Codex starts itself, below) | record id |
| `cwd` | working folder | card folder; "this window" check |
| `git.branch`, `git.commit_hash`, `git.repository_url` | as named | branch |
| `source` | `vscode` **for both** the terminal UI run inside VS Code's terminal and the extension | **not** usable to tell them apart |
| `originator` | `codex-tui` (terminal UI), `codex_vscode` (extension) | which kind of session; how to open it |
| `thread_source` | `user` | — |
| `cli_version` | `0.169.0` | — |
| `base_instructions` | very large | skip |

The design (§5.1) filters on `source`. That does not work: filter on
`originator` instead. Headless runs (`codex exec`) were not observed; expect a
third originator value and hide anything that is not a known interactive one.

### Threads Codex starts itself (observed 2026-12-30, `0.180.0-alpha.5.1`, extension)

Codex starts threads of its own under a thread the user started. Each has **its
own lock file and its own session file**, with the **same `originator`** as the
thread above it, so neither the lock nor the originator tells them apart. Two
kinds were seen:

- **An agent** the thread's model started to do part of its work.
- **The review of a command** (`guardian`): with automatic approval on, a second
  model (`codex-auto-review`) decides on each command that asks to leave the
  sandbox. An agent gets reviews of its own.

One user thread with three agents held ten locks at once. Their `session_meta`:

| Field | User thread | Agent | Review |
| --- | --- | --- | --- |
| `id` | thread id | its own id | its own id |
| `session_id` | same as `id` | id of the user thread at the top | id of the user thread at the top |
| `parent_thread_id` | absent | the thread that started it | the thread that asked (a user thread or an agent) |
| `forked_from_id` | absent | the thread it was copied from | absent |
| `source` | `"vscode"` | `{"subagent":{"thread_spawn":{"parent_thread_id","depth","agent_path","agent_nickname","agent_role"}}}` | `{"subagent":{"other":"guardian"}}` |
| `thread_source` | `user` | `subagent` | `guardian_review` |
| `agent_nickname`, `agent_path` | absent | e.g. `Ada`, `/root/price_checks` | absent |

The reader takes a thread for Codex's own when `source` is an object with
`subagent`, or `parent_thread_id` is there, and lists no card for it. An agent
(`thread_spawn`) whose turn runs is counted on the user thread at the top of its
line of parents; a review is counted nowhere. `forked_from_id` alone marks
nothing: a copy the user makes of a thread is the user's. `thread_source` is not
used: its values are not all known, and older files have only `user`.

**An agent's file starts as a copy of its parent.** Line 1 is the agent's own
`session_meta`; the parent's lines follow, its `session_meta` lines among them
(a file has one for each time its thread was taken up: ten in the thread
observed). Only the first `session_meta` names the file's thread: a later one
is read when it carries the same `id` and skipped otherwise. Read as the last
one wins, an agent's file says it is its parent.

Not known: whether an agent left working wakes a thread whose turn has ended.
The count is shown only inside a running turn and changes no state.

### Turns

| Line | Meaning |
| --- | --- |
| `event_msg` / `task_started` | a turn starts (`turn_id`, `started_at` epoch s) |
| `event_msg` / `task_complete` | a turn ended; carries `last_agent_message`, `completed_at`, `duration_ms` |
| `turn_context` | per turn: `cwd`, `model`, `effort`, `approval_policy`, … |
| `event_msg` / `thread_settings_applied` | settings for the turn; repeats `model`, `reasoning_effort` |

`model` is in `turn_context.model` (e.g. `gpt-6-luna`). `effort` is
`turn_context.effort`: `medium` in the extension, **`null`** in the terminal UI
when the user never picked one (the model's default, which the file does not
name): show no effort then.

### Messages: two shapes

The terminal UI and the extension write agent messages differently:

- **Terminal UI:** `event_msg` / `item_completed` with `item.type` =
  `AgentMessage` (and `UserMessage`, `CommandExecution`, `FileChange`,
  `Reasoning`). `item.phase` is `commentary` or `final_answer`.
- **Extension:** `event_msg` / `agent_message` (`message`, `phase`) and
  `event_msg` / `user_message` (`message`).
- **Both:** `response_item` / `message` with `role` `user` | `assistant` |
  `developer`. `developer` lines and the first `user` line carrying
  `<environment_context>` are instructions, not the user's words.

The last output is the last `final_answer` (or `task_complete.last_agent_message`).
Read both shapes.

### Running commands (activity while working)

`response_item` / `custom_tool_call` with `name: "exec"` is written **when the
call starts**. Its `input` is JavaScript source for Codex's code-mode host, for
example:

```js
const r = await tools.exec_command({cmd:"npm test",workdir:"/Users/dev/webshop",max_output_tokens:2000,yield_time_ms:10000});
```

The matching `custom_tool_call_output` (same `call_id`) and an
`item_completed` of type `CommandExecution` (with `command`, `cwd`, `status`)
follow when it ends. A `custom_tool_call` without its output is the command
running now. Pulling `cmd` out of JavaScript source is fragile: when the
pattern does not match, show no activity.

File edits go through the same `exec` call (an `apply_patch` inside the
source) and end with an `item_completed` of type `FileChange`.

`response_item` / `function_call` was seen once, named `wait`.

### Waiting for approval — owner decision 2026-11-17

The design (§5.2) expected no trace of an approval wait. There is one.

When Codex needs to leave its sandbox (here: network access for `curl`), it
writes the `custom_tool_call` **before asking**, and the source carries two
extra arguments:

```js
… sandbox_permissions:"require_escalated", justification:"May I download the price list?" …
```

No output follows until the user answers. In the sample the file stayed at that
line for two minutes, until the approval; then the output, the
`CommandExecution` and the rest of the turn followed.

**Owner decision (2026-11-17):** Codex cards show *Waiting for you* when the
last `custom_tool_call` of a running turn carries
`sandbox_permissions:"require_escalated"` and has no output yet. If the pattern
is not found the card says *Working*, as before. Known side effect: when
approvals are granted automatically, the card can read *Waiting for you* for a
moment.

Commands inside the sandbox (reading and editing the workspace) asked for
nothing and carry no such argument.

### Tokens: `event_msg` / `token_count`

```json
{"type":"token_count","info":{"total_token_usage":{"input_tokens":27918,"cached_input_tokens":24320,"cache_write_input_tokens":0,"output_tokens":104,"reasoning_output_tokens":0,"total_tokens":28022},"last_token_usage":{…},"model_context_window":258400},"rate_limits":{…}}
```

`total_tokens` = `input_tokens` + `output_tokens`: **`input_tokens` already
includes `cached_input_tokens`**, and `output_tokens` includes the reasoning
part. Do not add cached input again. `cache_write_input_tokens` is present
(0 so far). `token_usage_record` lines repeat per-response usage; the last
`token_count` is enough.

`rate_limits` describes the account; not read.

### Other line types (ignored)

`world_state`, `response_item` / `additional_tools`, `response_item` /
`reasoning` (encrypted), `custom_tool_call_output` bodies.

## The VS Code extension

Writes the same files to the same home folder, with `originator:
codex_vscode`; its lock is held by the extension's own `app-server` process.
Nothing in the file tells which conversation is in front in its side bar.

Starting a new conversation in the side bar **unloads the previous one**: its
lock was deleted within seconds. So an extension session counts as live while
it is the conversation loaded in the side bar; an older conversation leaves the
panel even though the user could switch back to it.

A window reload restarts the extension's `app-server`: the old process goes and
the conversation's lock with it. The side bar still shows the conversation, but
Codex loads it again (and creates its lock) only when the user sends the next
message. Until then the session has no lock and no card. Observed 2026-11-17:
reload at 20:28:00, lock back with the next message.

## A stopped turn: `event_msg` / `turn_aborted`

Pressing Esc during a turn (extension) wrote:

```json
{"type":"turn_aborted","root_turn_id":"…","turn_id":"…","reason":"interrupted","started_at":1794936045,"completed_at":1794936047,"duration_ms":2202}
```

No `task_complete` follows. The turn has ended: the card leaves *Working*.

## A thread the window took down

Each window remembers the threads it had live and could open (ids and times only, in its workspace storage, as for
Claude Code). A thread that stops being live while the window runs is forgotten after ten seconds; when the window
or the computer goes down, that never happens, and the next run finds it remembered. Such a thread with no lock
then gets a card only when its turn never ended (`task_started` with no `task_complete` or `turn_aborted`
after it): a closed card that reads *Interrupted*. A thread that has a lock again is live and leaves the list. The
remembered list has its own seven-day limit, so the twelve-hour rule for a lock left behind does not apply to it.

A window reload ends the extension's `app-server` (see "The VS Code extension"), so a turn running in the side
bar at that moment is cut off. A terminal session's daemon outlives a reload; its thread stays live. What a
shutdown leaves behind is not verified (see below): a lock that stays makes the thread read as live, not closed.

## Not verified

- A crash: does a killed daemon leave its lock files?
- Windows: paths, the daemon, lock deletion.
- `codex exec` (headless) and its `originator`.
- The plan (`update_plan`): the one attempt was stopped before Codex made a
  plan. Read it if present; do not depend on it.
- Compressed (`.jsonl.zst`) and archived sessions: not read by design.

## Matching a terminal-UI session to a VS Code terminal (design §5.5)

Observed with zsh on macOS: VS Code's shell integration reports `codex` with
`confidence` 2 (high) and the terminal's folder, also in a terminal that
survived a window reload. The thread's `session_meta.timestamp` came about a
second after that report. The match is: exactly one running `codex` in the
session's folder, started no later than a few seconds after the thread (or,
with several, the one started within ten seconds of it). A `codex` started
before the extension (re)started is not seen, so its session is not matched.
Not yet observed on Windows (PowerShell).
