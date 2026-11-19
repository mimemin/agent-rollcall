# GitHub Copilot as a third source — design

Date: 2026-11-18
Status: built on macOS (2026-11-18); Chat view sessions accepted by the owner on Windows (2026-11-19, build 0.5.7; reviewed and hardened as 0.5.8); terminal sessions not yet seen on Windows
Builds on: `2026-11-11-agent-rollcall-design.md` and `2026-11-12-codex-source-design.md`
Facts from: `docs/design/copilot-internals.md`

**Owner decision** marks something the owner said. **Design call** marks a choice
made here that the owner can overturn. **Unverified** marks something nobody has
yet seen working on a real session.

## 1. Goal

Show every live GitHub Copilot agent session as a card, next to Claude Code and
Codex, with the same states and without any hook: the extension only reads
`~/.copilot`.

Two clients write the same session format, and both are covered:

| Client | `client_name` in `workspace.yaml` | Agent seen |
| --- | --- | --- |
| Chat view in VS Code, session type "Copilot CLI" | `vscode-agent-host` | `1.0.108-0` |
| `copilot` in a terminal | `github/cli` | `1.0.114` |

## 2. Non-goals

- Inline completions and the old "Local" chat harness
  (`workspaceStorage/.../chatSessions`), which is being removed.
- Cloud agent sessions: they do not run on this machine.
- The flat `session-state/<id>.jsonl` files of old CLIs (0.0.x).
- Subagent cards, counts or separate token totals in this version. A subagent's
  lines live in the parent's file and its permission requests still count (§5).
- Reading `session-store.db`, `session.db`, logs or the MCP config.
- Writing anything under `~/.copilot`, or starting any Copilot process.

## 3. Which sessions are listed — Design call

A session gets a card when all of these hold:

1. its folder name under `session-state` is a session id;
2. its `events.jsonl` exists and holds `session.start`. This hides the empty
   folders the Chat view prepares ahead of a first message;
3. it has an `inuse.<pid>.lock` whose pid is alive (`process.kill(pid, 0)`, where
   `EPERM` also means alive);
4. `client_name` is one of the two in §1. Any other value is hidden and reported
   through the format notes;
5. it is not past the staleness limit of §4.

## 4. When a card goes

**Terminal.** The card goes when the lock is gone or its pid is dead. Both follow
`session.shutdown` at once on a clean exit, and the pid check covers a crash.

**Chat view — Owner decision (2026-11-18).** Closing a session writes nothing, and
the lock and the `copilot-runtime` process outlive it, so the card cannot know.
It settles to *Idle* and then leaves the list:

- A session with an open turn but no open tool or permission, and no new line for
  **30 minutes**, reads *Idle* (`QUIET_MS`). It no longer claims to be working.
  An open tool keeps *Working*, because a long command writes nothing while it
  runs.
- A session with no new line for **12 hours** is dropped (`STALE_MS`, the value
  Codex uses). A new line brings it back.

Accepted limit: a session closed while it waits for an answer keeps reading
*Waiting for you* until the 12 hours pass, and one closed with an unseen last
message keeps *Your turn* until it is seen. Hiding a real wait is the worse error.

**Ended with an unread answer — Owner finding (2026-11-19).** On Windows VS Code
shuts a session down seconds after its turn once the user has left the chat, so
the card of an answer nobody had read went before it could be clicked. A Chat view
session that has ended now stays listed, reading *Your turn* since its answer,
for as long as VS Code's own record shows its chat as unread (`copilot-internals.md`,
"Read marks"). Opening the chat in VS Code marks it read and the card goes. The 12
hours still apply. Without VS Code's record an ended session is not listed.

## 5. States

The reader folds `events.jsonl` into a summary and feeds the shared `deriveState`.
Pairing uses `requestId` and `toolCallId`. **`turnId` is never used**: it restarts
from 0 with each user message, and some `user.message` lines have none.

| Card | What the file shows |
| --- | --- |
| *Waiting for you* | a `permission.requested` with no `permission.completed`, or an open `tool.execution_start` named `ask_user` |
| *Working* | a turn is open: after `user.message` or `assistant.turn_start`, and not closed as below |
| *Your turn* / *Unanswered question* / *Idle* | the turn is closed; `deriveState` chooses from the seen mark and whether the last text ends in a question |

A turn is **closed** by either:

- `assistant.turn_end` when the last main-agent `assistant.message` had no
  `toolRequests` and nothing is open. A `turn_end` after a message with tool
  requests is only a step between the agent's own turns;
- `abort` or `session.shutdown`. These also clear every open tool and permission,
  because a refusal in the terminal leaves its tool with no
  `tool.execution_complete`.

Lines carrying `agentId` or `parentToolCallId` do not open or close the main turn
and do not set the last text. Their permission requests do count as waiting.

`stateDetail` and `activity` name the tool and its short description, as the other
tools' cards do. For `ask_user` the detail is its `message` argument.

A question in plain text, which is what the terminal did, is not *Waiting for you*.
It reads *Your turn*, then *Unanswered question*, as in the other tools.

## 6. What the card carries

| Card field | From |
| --- | --- |
| title | `workspace.yaml` `name`, else the first user message, else the short id |
| cwd, branch | `session.start.context`, with `workspace.yaml` as fallback (the terminal's `context` held only `cwd`) |
| model, effort | the latest `session.model_change`, else `session.start` |
| tokens | sum of `session.usage_record.usage`; `inputTokens` includes the cache reads and writes, so the card's input is the rest |
| last output | the last main-agent `assistant.message.content` |
| entrypoint | `client_name` |

Context size and plan progress stay empty in this version.

## 7. Opening a card

**Terminal session.** Show its terminal, using the shell-integration matching Codex
already has. The rule stays: never the wrong terminal, so no match means no jump.
The matcher becomes shared, with a `copilot` command test beside the Codex one.

**Chat-view session — Owner decision (2026-11-18).** A card goes where the user has
the session, as for the other tools.

A Chat view session runs in VS Code's agent host under the host's own id; the id on
disk opens a second copy of another kind, so it is never used as an address
(`copilot-internals.md`, "Opening a session"; found on 2026-11-19, after builds
0.5.0 to 0.5.5 had opened that copy). The card looks the host's session up in VS
Code's own database, read only, and opens the link VS Code's own opener takes for
it with `vscode.open` and no options. That shows the chat tab the session has, else
the Chat view, and reopens or moves nothing, so a pending confirmation stays.

Where the database does not name the session, the Chat view comes forward with its
session picker open. The setting `agentRollcall.copilot.openByLink` of build 0.5.5
is gone: its link carried the id on disk.

## 8. Structure

Follows Codex; shared code names no tool.

```
src/sources/copilot/paths.ts          home folder, session id test
src/sources/copilot/events.ts         the accumulator for events.jsonl
src/sources/copilot/copilotSource.ts  SessionSource: scan, locks, records
src/tools/copilot/info.ts             name, logo
src/tools/copilot/copilotTool.ts      Tool and factory
src/tools/copilot/openSession.ts      §7
src/tools/copilot/agentHost.ts        §7: the session in VS Code's own record
```

- **Home:** the setting `agentRollcall.copilotHome`, else `$COPILOT_HOME` (the
  built-in extension reads it too), else `~/.copilot`.
- **Settings and text:** `agentRollcall.copilot.enabled`, both language files,
  README, changelog and manifest.
- **Logo:** a single-path 24×24 drawing added under `docs/design/logos`.
- **`scripts/check-formats.mjs`** learns the Copilot shapes.

**Reading cost — Design call.** Folders pile up, so not every one is read on every
pass. Sessions already known to be live are checked every 2 s. The whole
`session-state` folder is scanned when the folder watcher fires, debounced, and at
most every 30 s otherwise. `JsonlReader` reads only appended bytes. Lines reach
40 KB, and the accumulator keeps fields, never whole lines. `workspace.yaml` is
re-read when its size or time changes, because it is rewritten in place.

**Format notes.** Unknown event types are expected to grow, so only a shape the
states rest on is noted: an unknown `permission.completed.result.kind`, or an
unknown `client_name`. `copilotVersion` is the version reported.

## 9. Privacy

Same rules as the other tools: read-only, nothing leaves the machine, and message
text is held only as the last output and title the card shows. Fixtures use invented
values only, never a copied line.

## 10. Build order

1. Test in a real window which call focuses an existing Chat-view session (§7). Done.
2. Fixtures and the accumulator, test first (§5).
3. The source: scan, locks, pid check, staleness (§3, §4).
4. The tool, settings, logo and text.
5. Opening (§7), with the shared terminal matcher.
6. `check-formats`, docs, version.

## 11. Testing and acceptance

Unit tests from fixtures cover: each state; a tool step between turns; approval and
both forms of refusal; `ask_user` open, failed and answered; a subagent's lines;
repeated `turnId`s; an empty folder; a dead pid; both time limits; an unknown client;
malformed lines; no Copilot folder.

Acceptance in the owner's window:

1. A Chat-view session and a terminal session each appear within a few seconds with
   the Copilot logo, and an empty new chat does not.
2. Each reads *Working*, then *Your turn*.
3. A command that needs approval shows *Waiting for you* until it is answered, whether
   approved or refused.
4. A terminal card goes when `copilot` exits.
5. Clicking behaves as §7 states.
6. Model, branch and tokens match what Copilot shows.
7. With Copilot switched off its cards go and the other tools are untouched.
8. `~/.copilot` holds nothing written by the extension.

Windows is checked as well, since the first notes came from there and the live
observation from macOS.

**Result on Windows (2026-11-19, VS Code 1.147.0, build 0.5.7).** The owner walked
points 1 to 3 and 5 to 7 with Chat view sessions and found them as stated; point 5
only after builds 0.5.6 and 0.5.7 (§4 and §7). For point 6 the model and the effort
matched VS Code's own record, and the token total matched Copilot's accounting in
`session.shutdown` on four sessions. Point 8 holds by the code: the only files
written are the extension's own state and token cache in its storage folder. No
`copilot` ran in a terminal on that machine, so the terminal half of point 1 and
point 4 rest on the macOS observation.

## 12. Open questions

- What happens to locks and sessions when a window reloads or VS Code quits. The
  rules above stay safe either way, but a card may leave and come back.
- Whether the terminal also uses `ask_user`. §5 handles both.
