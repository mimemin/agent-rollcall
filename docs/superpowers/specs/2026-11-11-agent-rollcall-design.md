# Agent Rollcall — design

Date: 2026-11-11
Status: draft, waiting for the owner's approval
Repository: `mimemin/agent-rollcall` (public, MIT, not commercial)

Throughout this document, **Owner decision** marks something the owner said or
confirmed. **Design call** marks a choice made while writing the design that the
owner has seen but may still overturn. **Builder's call** is left to whoever
builds it.

## 1. Why this exists

The owner runs about six Claude Code sessions at once, as tabs of the official
Claude Code VS Code extension (`anthropic.claude-code`) on Windows 11. After
giving each session a prompt they turn to other work on another monitor and
come back for a few seconds at a time. Today that glance is expensive:

- the official session list re-sorts as content arrives, so a session is never
  where it was;
- to learn a session's state they must open it, and they end up opening the same
  session several times because nothing records which ones they already checked;
- nothing shows, in one place, which sessions are working, which have handed
  work to subagents, and which are waiting for them.

Agent Rollcall is one panel inside VS Code that answers, in a few seconds and
without opening any session: *what is each session doing, and does any of them
need me?*

Twelve existing Marketplace / Open VSX extensions were reviewed from source on
2026-11-11. None covers the request; the closest met 4 of 12 requirements. None
shows the last assistant output on the overview, the peer name, or the effort
level, and none keeps fixed-position cards in the bottom Panel.

## 2. Goals

1. A few-second glance tells the state of every live session.
2. A session stays where it is on screen. Activity never moves a card.
3. Sessions that need the user stand out, and the user can jump to one in one
   click.
4. The user can tell which sessions have something new since they last looked.
5. Read-only and private: it reads local files and shows them. Nothing else.
6. It looks like part of VS Code in any colour theme.
7. The repository looks like a professionally maintained public project.
8. Other agent tools can be added later without touching the panel.

## 3. Non-goals for version 1

- Readers for tools other than Claude Code (Codex, Gemini CLI, Copilot, Cursor).
  Only the boundary that lets them be added (section 6).
- Acting on a session from the panel: approving a permission, answering a
  question, sending a prompt. The panel shows and jumps; the user answers in the
  session itself.
- Operating-system notifications (toasts) and sounds.
- Reading the Superpowers progress ledger (`.superpowers/sdd/*/progress.md`).
- Session history browsing, search, cost dashboards, quota meters.
- Publishing to the VS Code Marketplace. Version 1 ships as source plus a
  `.vsix` attached to a GitHub release.

## 4. Anti-goals

These would make the result a failure even if it technically works.

- **Cards that move by themselves.** No re-sorting on activity or state.
- **Guessed numbers.** No progress percentage unless it is known exactly. An
  unknown field reads "unknown" or is absent; it is never invented.
- **Writing anywhere under `~/.claude`**, including `settings.json`, hooks,
  transcripts and the credentials file. Never read `.credentials.json` or the
  `sessions/*.key` files at all.
- **Any network call or telemetry.** The extension has no outbound traffic.
- **Spawning `powershell.exe`** or any encoded command. Endpoint security tools
  commonly react to that pattern.
- **Starting a second Claude process** for a session (for example
  `claude --resume`) as a way to "open" it.
- **Stealing focus**, opening itself at startup, or moving the user's panels.
- **Real data in the public repository.** Screenshots, test fixtures, README
  examples and docs use invented session titles, names, branches and output.
  Real transcripts and real session names never enter the repo. The mockups in
  section 12 were anonymised for this reason.
- **Rendering assistant output as HTML.** Transcript text is untrusted; it is
  always inserted as text.

## 5. What the user sees

Three approved mockups exist (invented data): cards at three panel sizes, the
hover preview with progress, and the status bar item. They are the reference
for layout; the theme colours in them are stand-ins (section 5.7).

### 5.1 Where it lives — Owner decision

A view named **Sessions** in the bottom Panel, beside Terminal, Problems and
Output. Not an editor tab. Because it is a normal VS Code view the user may drag
it elsewhere; it must behave at any size.

The view's tab shows a badge with the number of sessions that need the user
(states *Waiting for you* and *Your turn*).

### 5.2 Cards — Owner decision

Each session is a card with, top to bottom:

1. State chip (icon + text, never colour alone) and how long it has been in that
   state.
2. Title.
3. Progress line, only when known exactly (5.6).
4. Last output, clamped to three lines (5.5).
5. Footer, set off by a hairline, on one line: branch on the left; model ·
   effort and tokens on the right. The model is shown without its `claude-`
   prefix and release date. The peer name and its copy control are in the
   preview only (Owner decision, 2026-11-12: with the peer name the footer
   read as cluttered, and the name is needed only when messaging a session).

Model, effort and tokens stay **on the card** (Owner decision). If the card
feels crowded, reduce the meta text one step rather than removing fields.

Clicking a card jumps to the session (5.9) and marks it seen.

### 5.3 Responsive behaviour — Owner decision

The reference size is about 820 × 480 px.

- Wide: cards in an auto-filling grid (three columns at the reference size).
- Narrow (about 480 px): one column, last output clamped to two lines.
- Short (about 200 px high): cards collapse to one-line rows — state, title,
  start of last output, time.

### 5.4 The five states — Owner decision

(A sixth, *Unanswered question*, was added on 2026-11-12: §5.4b.)

| State | Meaning | Derived from |
| --- | --- | --- |
| Working | Doing its own work | registry `status: "busy"` and the main transcript is advancing |
| Waiting on subagents | Producing nothing itself; delegated work is running | main transcript not advancing and at least one subagent transcript growing; show how many are active |
| Waiting for you | A permission or question dialog is open | registry `status: "waiting"`; show `waitingFor` and, if derivable, the pending tool call |
| Your turn | Turn finished and the user has not seen the last message | registry `status: "idle"`, last assistant message newer than the session's seen mark |
| Idle | Turn finished and seen | `idle`, nothing new |

Details:

- A subagent that stopped with a background command of its own still running, or
  that the session woke with a message, still counts as delegated work, although
  its meta file may say finished. (Owner finding, 2026-11-18: such a session fell
  to *Idle* while its message said it was waiting on the agent's work.)
- *Waiting on subagents* covers both shapes of delegation: the main turn ended
  and background subagents are still running, and the main turn is blocked
  inside a subagent call. In the owner's words: "it gave the work to a subagent
  and is waiting itself". Once the session is no longer busy only background
  subagents count, since a foreground one left unfinished then was
  interrupted. A session that keeps doing its own work while
  subagents run beside it stays *Working* and shows "· N subagents" on the chip.
  **Design call.**
- When the user replies in a *Your turn* session, the registry flips to `busy`
  and the card becomes *Working* with no user action in the panel.
- "Finished" and "asked whether to continue" are the same in the registry. The
  card shows the end of the last message and the user judges. If the last
  message ends with a question, the chip adds "· question". **Design call**,
  explicitly a heuristic.
- A session whose own turn ended but which is still `busy` with no active
  subagent transcript is waiting on other background work (for example a
  background shell command). Show it as *Waiting on background work*, the same
  visual state without a subagent count. **Design call.**
- A session that is no longer busy but has a background command still running
  (§5.6a) also reads *Waiting on background work* instead of joining the idle
  line: the owner asked for a build and wants to see that it still runs. (Owner
  request, 2026-11-12.) This holds whether its last message has been seen or
  not: the command will wake the session, so the turn is not the user's yet.
  The first build showed *Your turn* until the message was seen; the owner
  found a session that said "the build still runs" in blue, and saw it turn to
  *Waiting on background work* only after a visit (2026-11-17). An unseen
  message that ends with a question is still *Your turn*, and an unseen message
  becomes *Your turn* when the last command ends without waking the session.
- A session whose process has exited is dropped from the panel.

Which sessions get a card — Owner decision, to be tuned in use: Working, Waiting
on subagents, Waiting for you and Your turn are cards. Idle-and-seen sessions
leave the grid and collapse into a single "N idle sessions" line pinned to the
bottom edge of the panel like a footer, collapsed by default, which expands
upward to a plain list (Owner decision, 2026-11-12, after the first run in a
real window). A session that becomes active again returns to
its remembered position.

### 5.4a Closed sessions — Owner decision, 2026-11-12

Reloading the window or restarting the editor ends every session process. The
official extension restores the session tabs, but starts a session again only
when its tab is first shown (observed by the owner in 2.1.322). Without more,
the cards of the sessions that were open would be gone until each tab is
visited.

So the extension remembers, per window, the sessions the official extension
ran in it (session id, start time, time last seen running; no path, title or
text). After a reload, each remembered session that has no process is listed
with a sixth state, **Closed**: a card drawn as an outline, at its remembered
place, with the content read from the session's own transcript and the time
since it last ran. A session whose transcript cannot be found is not listed.

- A click opens the session like any other card (§5.9). When its process
  runs, the card becomes a normal one.
- The card has a control in its corner that removes it for good.
- A closed session is forgotten after seven days.
- Closed cards are not counted by the status bar item or the view's badge,
  and are not in the status bar hover.
- A session that ends while the window keeps running is not shown as closed:
  it is forgotten after a short grace period. When the window itself goes
  down, its sessions end within moments and the extension with them, so the
  removal never happens and they are remembered. (Design call.)
- Only sessions this window can open are remembered (§5.9).

Known limits:

- Two windows whose folders contain one another (`C:\work` and
  `C:\work\webshop`) both remember a session of the inner folder, and after a
  restart both show it as closed. Opening it from the outer window while the
  inner one holds its restored tab can open it twice (§5.9).
- When the registry cannot be read for longer than the grace period while the
  window keeps running, its sessions are forgotten until they are listed
  again; a reload during that time brings back no closed cards.

Seen in a real window (owner, 2026-11-12, official extension 2.1.322): the
owner keeps Claude Code in the side bar, and each closed card clicked opened
its session in a new editor tab. The open command was called with the session
id alone; called that way the official extension opens a session it does not
show yet in an editor tab and rewrites the user's preferred location to
"panel". The command is now called with the option that honours the
preferred location (§5.9), so such a session opens in the side bar when that
is where the user keeps Claude Code.

The official setting follows the last place Claude Code was opened in, so it
can say "panel" in a window whose sessions all live in the side bar. When a
closed card is clicked while the setting says "panel" and the window has no
session tab, the extension asks where to open it: *Open in Side Bar* sets the
official setting to the side bar and opens it there, *Open in a Tab* opens a
tab and is remembered, and closing the question opens nothing. This is the
only place the extension writes a setting of another extension, and only on
the user's click. (Owner request, 2026-11-12.)

### 5.4b Unanswered questions — Owner decision, 2026-11-12

Found in use: a session asked the owner eight questions and ended its turn.
The owner looked at it without answering; the seen mark made it *Idle*, it
left the grid, and the questions were forgotten for hours. Seeing is not
answering.

- A session that is not busy, whose last message has been seen and ends with a
  question (the same heuristic as the "· question" mark, §5.4), is
  *Unanswered question* instead of *Idle*. It is a sixth state, a card.
- It ends when the user replies (the session becomes *Working*) or sets it
  aside with the **×** on the card, which sends it to the idle line. A newer
  question brings the card back; a set-aside mark covers only the message it
  was made for.
- The card does not move (§5.11). It carries *Your turn*'s colour and coloured
  edge, with a question mark as its marker. A quieter card without the edge was
  built first; the owner, seeing it among working cards, could tell it apart
  by its label only (2026-11-12), so it now weighs as much as *Your turn*. In
  the status bar hover these sessions are listed after the *Your turn* ones.
- It counts among the sessions that need the user: the view badge and the
  status bar's "need you" figure include it. **Design call**, stated to the
  owner.
- Order of precedence: background subagents come first, then an unseen
  question, then an unseen message of a session with no background command
  running; an unanswered question comes before *Waiting on background work*.
- The set-aside marks are stored beside the seen marks (ids and times only),
  shared by all windows, merged and pruned the same way.
- Limit: a message that lists questions and ends with a full stop is not
  detected. Sessions that were already idle with a closing question when this
  shipped become cards once; the **×** clears them.

### 5.4c Work that never ends — Owner question, 2026-11-18

After the subagent fix of 0.3.1 the owner asked how the panel copes with two
limits: a session that leaves a command running for good (a dev server, a
watcher) reads *Waiting on background work* until that process dies, and the
signals the states rest on are undocumented and can change under a tool
update. The answer was agreed in four parts; this section is the first.

- No time-based rule: a 29-minute build and a day-long server cannot be told
  apart by duration. The user tells them apart.
- A card in *Waiting on subagents* or *Waiting on background work* leads with
  the oldest thing it waits on, named by the command's own description (or *A
  subagent*), with how long it has run and "+N" for the rest. The command
  line is still never shown (§5.6a).
- When nothing but such work holds the session (not busy, no subagent still
  writing, every wait with a known start), the card carries the **×**, *Don't
  wait for this*. It records a "waits aside" mark at the moment of the
  click, stored and shared like the seen and set-aside marks (§5.4b). Work
  that started at or before the mark is no longer waited on; work started
  after it is. The command still shows as running on the Background line and
  in the preview.
- A seen message then reads *Idle*; an unseen one *Your turn*; a question
  *Unanswered question*, by the usual table.
- Not touched: *Waiting for you*, a busy session, a subagent still writing
  (it ends by itself).

The second part is for the tool updates. A reader that meets a shape it does
not know *where a state depends on it* reports the kind (never the content):
for Claude Code a subagent note that is none of the known sentences, a
`run_in_background` call answered without a task id, a registry status word
outside the known three, a `worktree-state` without `originalCwd`; for Codex a
session file without `session_meta`, or one of three or more lines of no known
type. Unknown entry types as such are not reported: a transcript holds many
(`frame-link`, `atis-latch`, …) and new ones appear with most updates. Nor is
a new version by itself: Claude Code went from 2.1.317 to 2.1.327 in a week on
the owner's machine, and a notice at every update would be permanent. The
kinds are collected per tool for the window's run (`formatNotes.ts`), shown as
one sentence above the cards naming the tool and the newest version seen, and
written once per tool, version and kind to the *Agent Rollcall* output
channel. The states fall back to what the reader could read, as before.
Copilot uses the same module. The third part is `scripts/check-formats.mjs`
(`npm run check:formats`): every local file of both tools through the same
readers, with the versions seen, the entry types not read and the kinds not
known, exit 1 on a kind; for after a tool update. The fourth, an opt-in hook
that would give "waiting for approval" and the end of background work from
the tool itself, is not built: the owner's "no hooks" decision stands until
they choose otherwise.

### 5.5 Last output

The last assistant **text** block of the main transcript (not thinking, not tool
input). While a session is working, also show what it is doing now: the latest
tool call as a short label (tool name plus a trimmed argument, for example
`Bash: npm run test`). For *Waiting for you*, lead with what it is waiting for.

### 5.6 Progress — Owner decision

Shown only when the session keeps Claude Code's built-in task list: "4/9", a
thin bar, and the current item's name on the card; the item list in the
preview. Otherwise nothing is shown.

The owner's recent sessions never used the task list, so its transcript shape
was **not verified**. Capturing a real sample is the first build task for this
feature (section 9). The README documents the tip "ask your agent to keep its
task list updated while executing a plan"; the owner will add that rule to their
own global `CLAUDE.md` separately, outside this repository.

### 5.6a Background commands — Owner request, 2026-11-12

The owner asks a session for a build and then, in their words, waits with "zero
information": are the commands running, did they finish, did one fail. A
session starts such commands (type check, build, test run) in the background,
ends its turn and is woken when they end.

The card shows one line, `Background: 1 failed · 2 running · 1 done`: counts by
state, a failure first and in the error colour as well as in words. The card
names no command (owner: "I do not need to see the command names"). The preview
lists each command under the short description the session itself gave it, with
its state and how long it has run, or how long ago it ended. The command line
is never shown. Rows layout shows the same line before the last message.

Rules (**design calls**):

- Read from the transcript only (§7): no process list, no shell.
- Running commands are always listed. Ended ones stay until the user's next
  prompt in that session: they are the results of the last request.
- States: running, done, failed, stopped (stopped by the session or the user).
  An end with an unknown status word counts as stopped.
- A command left running by an earlier process of the session (window reload,
  restart) is dropped, since nothing will report its end. A closed session
  shows none.
- They change neither the status bar number nor the badge on their own, and a
  failure does not make a session "need you": the end of a command wakes the
  session, which reports it in its own words.
- At most 30 commands are held per session, ended ones dropped first.

Known limits: a watcher or a dev server started in the background keeps its
session on a card for as long as it runs, and for that long a finished turn of
that session reads *Waiting on background work*, not *Your turn*, unless its
message ends with a question. Whether the registry stays `busy`
while only a background command runs was not checked; both cases end in the
same state.

### 5.7 Theme — Owner decision

The panel carries no palette of its own. Background, borders, text and font come
from the active VS Code theme through `--vscode-*` variables and follow theme
changes live, including high-contrast themes. State colours come from the
theme's own chart / status colours. It must not stand out from neighbouring
views.

### 5.8 Hover preview — Owner decision

Hovering a card (or focusing it and pressing Enter/Space) opens a preview
**inside the panel**, laid out like VS Code's own rich hover: a header with the
title; a key/value block (state, peer name with copy, branch and working folder,
model · effort, tokens with breakdown); the task list when known; a longer
stretch of the last output; and a footer with *Go to session*, *Copy name*,
*Mark as seen*. Escape closes it.

A webview cannot draw outside its own area, so the preview is bounded by the
panel; in a short panel it shows less. This was explained and accepted.

Only one part of the card opens the preview on hover: its body (the background
line, what the session is doing, the end of its last message), or its title on
a card that has no body. A preview that has to overlap its card opens under or
over that part, not on it. After the close button or Escape it stays closed
until the pointer has left that part. (Owner finding, 2026-11-16: in a narrow
panel on a laptop the preview opened from the whole card, covered it, came back
at once after ×, and the card could not be clicked to go to the session. The
title was the first choice; on 2026-11-17 the owner found the body the more
natural place, since the preview shows more of the same text.)

### 5.9 Jumping to a session

*Go to session* opens that session's tab in the official extension. Two known
routes: the documented URI `vscode://anthropic.claude-code/open?session=<id>`,
and the official extension's `claude-vscode.editor.open` command with the
session id (undocumented arguments, used by three reviewed extensions).
Builder's call which is primary; the other is the fallback.

The command is called with `{ programmatic: 'honor-preferred-location' }` as
its sixth argument: a session the official extension already shows is focused
where it is, one it does not show opens where the user keeps Claude Code (side
bar or editor tab, the official `claudeCode.preferredLocation` setting), and
that setting is never changed by a jump. (Owner finding, 2026-11-12.)

Sessions that do not belong to this window (another VS Code window, or a
terminal CLI session) cannot always be opened. Then the action explains why
instead of failing silently, and never starts a new process.

A session that has moved into a git worktree still belongs to the window that
started it, and its working folder is then usually outside that window's
folders. So the window test goes by the folder the session was started in
(the `originalCwd` of the transcript's latest `worktree-state` entry) and by
the working folder only when the session is in no worktree. (Owner finding,
2026-11-17: a session started in the window and moved to a worktree was
refused as "another VS Code window".)

The anti-goal outranks the one-click jump. If the early spike (section 9) shows
that neither route can focus an already-open tab without resuming the session a
second time, stop and bring that to the owner; do not ship a jump that
duplicates a session.

### 5.10 Status bar item — Owner decision

A status bar item "Sessions: N" (Owner decision, 2026-11-12: with the colon)
where N is the number of active sessions: every session that is not idle
(Owner decision, 2026-11-12, after the first run: a count of only the sessions
needing the user read as a total and seemed to lose a session once it started
working). Its hover is a native VS Code tooltip listing the active sessions
(state, title, and what the session waits for or said last; a working session
shows state and title only, since its line would change with every tool call
and redraw the open hover — owner finding, 2026-11-17), the ones
needing the user first, with a link that opens the panel. It works while the
panel is closed. It takes the warning colour while a session waits for the
user; with N = 0 it is quiet. The view's badge keeps counting only the sessions
that need the user.

### 5.11 Order and views — Design call, shown to the owner in a mockup

- Default order is session start time, oldest first; new sessions append.
- The user can drag cards to reorder; the order is remembered.
- A view switch offers **Auto** (default: cards, rows when short), **Cards**,
  **Rows**. The earlier "list + preview" mockup is not built.
  The switch is one button in the view's title bar that goes from Auto to Rows
  and back. Its icon is that of the mode a press moves to, as on VS Code's own
  view buttons ("View as Table" in Problems); its tooltip names that mode and
  the one in use, since Auto and Rows look the same in a short panel. Cards is
  reached from the list in the Command Palette or in the settings; from there
  the button goes to Rows. Earlier builds, all changed on the owner's findings
  of 2026-11-17: a list to pick from (one step too many); the icon of the mode
  in use (read as the wrong icon); a stop at Cards between Auto and Rows (a
  press that changed nothing, as Auto shows cards wherever they fit).

### 5.12 "Seen"

**Owner decision:** every finished turn becomes *Your turn*, even when that
session's tab is already the one in front. No signal is ever dropped because a
tab happened to be open or the window happened to be focused; the accepted cost
is one extra click for a session read in the front tab and not replied to.

**Design call:** a session is marked seen when the user clicks its card, uses
*Mark as seen*, or switches to that session's tab from another tab. (Replying
needs no mark: the session becomes *Working*.) Detecting tab activation must be
reliable (the builder should spike matching the active tab to a session); if it
cannot be made reliable, drop it and keep the two explicit actions. Seen marks
and card order live in the extension's own storage, shared across VS Code
windows: a change made in one window shows in the others within a few seconds
(mechanism is the builder's call).

### 5.14 Which sessions are listed — Design call

*A closed session is a row under one line, not a card, since 2026-12-23
([2026-12-23-closed-strip-design.md](2026-12-23-closed-strip-design.md)).*

*Changed by the owner on 2026-12-23: a window lists its own sessions and counts the others
([2026-12-23-window-scope-design.md](2026-12-23-window-scope-design.md)).*

Every live registry entry of `kind: "interactive"` on this machine, whichever
VS Code window or terminal it runs in: the point is one screen for everything.
Other kinds (headless or scripted runs) are hidden in version 1. The view badge
and the status bar count include every listed session that needs the user, also
those this window cannot open; they still need an answer.

### 5.13 Language — Design call

UI text in English and Turkish, chosen by VS Code's display language.

## 6. Structure

- A **session record** is the only thing the panel knows: id, source tool,
  title, peer name, state (+ detail), state-since time, working folder, branch,
  model, effort, token totals, last output, current activity, progress, active
  subagent count, whether it can be opened. Every field except id and state may
  be unknown.
- A **source** produces session records and change events. Version 1 has one:
  Claude Code. Adding Codex or another tool later means adding a source; the
  panel, status bar and storage do not change.
- The webview is a view of the records. All file reading happens in the
  extension host.

Language is TypeScript. Bundler, test runner and whether the webview uses a UI
library are the builder's call; prefer few dependencies and no runtime network
resources (strict webview CSP, no remote scripts or fonts).

## 7. The Claude Code source — what was verified

Verified on the owner's machine on 2026-11-11 with Claude Code 2.1.319 / 2.1.322,
by reading files only. **Both file formats are undocumented internals and can
change with any Claude Code update.** Anthropic's docs say the transcript entry
format is internal. Parse defensively: an unreadable field becomes "unknown", an
unrecognised file degrades that one card, nothing crashes the panel.

**Registry: `~/.claude/sessions/<pid>.json`** — one small file per live process.
Observed fields: `pid`, `sessionId`, `cwd`, `startedAt`, `procStart`, `version`,
`kind` (`interactive`), `entrypoint` (`claude-vscode` for the official
extension), `name` (for example `myproject-27`; this is the name other sessions
use to message it — the "peer name"), `status` (`busy` | `idle` | `waiting`),
`waitingFor` (seen: `"input needed"`), `statusUpdatedAt`, `updatedAt`. Files of
exited processes can linger, so check that the pid is alive. The sibling
`<pid>.<hash>.key` files are secrets: never open them.

**Transcript: `~/.claude/projects/<folder-slug>/<sessionId>.jsonl`** — JSON
lines. Observed entry types and fields used here:

- `ai-title` → `aiTitle` (session title; the last one wins).
- `assistant` → `message.model`, `message.usage` (`input_tokens`,
  `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`),
  `message.stop_reason`, `message.content[]` blocks (`text`, `tool_use`, …),
  plus entry-level `effort` (for example `high`), `gitBranch`, `cwd`,
  `timestamp`.
- `user` → `gitBranch`, `cwd`, `timestamp`, `permissionMode`.
- Subagents: `<sessionId>/subagents/agent-<id>.jsonl` and `.meta.json`.

Observations that shaped the state rules: a session with `status: "busy"` whose
main transcript ended its turn 38 minutes earlier while its subagent files were
written seconds ago (the *Waiting on subagents* case); and a session reported
`waiting` / `input needed` that returned to `idle` after the user answered.

Not verified, for the builder to settle with real samples:

- the task-list entries (5.6);
- whether one API response appears as several `assistant` entries sharing a
  `message.id` (token sums must not double count if so);
- four registry entries had no transcript under any project folder; cause
  unknown. Such a session shows its peer name as title and unknown fields;
- how to tell a reused pid from the original process without spawning a shell;
- `CLAUDE_CONFIG_DIR` or a non-default Claude home.

**Tokens — Design call.** The card shows one number: all tokens the session has
processed since it started (input + cache write + cache read + output), main
session plus its subagents. The preview breaks it down (input, output, cache
read, cache write; main vs subagents) and shows the current context size. The
subagent share is counted in the background; until it is known, the card shows
the main session's total followed by `+`.

**Performance.** Transcripts reach many megabytes and grow constantly. Read
incrementally from the last offset, watch for changes rather than re-reading,
compute totals once per file and keep them up to date. The panel must stay
responsive with 20 live sessions and must not noticeably load the machine while
hidden. Main transcripts load in priority order (waiting, then busy, then idle),
two at a time, and each card is published as soon as its first read completes.
Each subagent transcript is counted once, in the background, and the totals of
finished subagents are cached across restarts. A card carries a `loading` marker
until its main transcript has been read once to its end.

## 8. Privacy and safety

- No network, no telemetry, no update check. State this in the README.
- Read-only on Claude Code's files (section 4).
- Webview: strict CSP, no remote resources, all transcript text inserted as
  text.
- The panel displays excerpts of private conversations on screen by design; it
  stores none of them. Only seen marks, order, settings and a cache of token
  totals (numbers keyed by a hash of the file path) are persisted.

## 9. Build order hints

Not a plan; constraints a plan should respect.

1. Capture and commit **synthetic** fixtures first, shaped like the verified
   formats, including a task-list sample captured from a real session and then
   rewritten with invented content.
2. State derivation (section 5.4) is the core and is pure logic: build it
   test-first against fixtures.
3. Verify the jump routes (5.9) and tab-activation detection (5.12) on the real
   official extension early; both rest on behaviour that is not fully
   documented.

## 10. Testing and acceptance

- Unit tests for parsing and state derivation from fixtures: every state in
  5.4, stale registry file, missing transcript, unknown fields, malformed lines.
- Manual acceptance on the owner's machine with real sessions:
  1. Six sessions in mixed states show the right state within a few seconds of
     each change.
  2. Activity never moves a card; a dragged order survives a VS Code restart.
  3. A session waiting on subagents is shown as such, with a count.
  4. Replying in a *Your turn* session turns its card to *Working* unaided.
  5. *Go to session* opens the right tab; no new process appears.
  6. Switching between a light, a dark and a high-contrast theme needs no reload
     and nothing looks foreign.
  7. At 820 × 480, 480 wide and 200 high the layouts match the mockups.
  8. With the network disconnected everything works; no outbound connection is
     attempted.

Platform: developed and accepted on Windows. macOS and Linux should work (paths
come from the home directory, no shell is spawned) and are labelled untested in
the README until someone verifies them.

## 11. Repository quality — Owner decision

The repository is public and must not look amateur. It follows what
well-maintained VS Code extension repositories do:

- `README.md`: one-line pitch, a hero screenshot or short GIF (invented data),
  what it shows, install from the release `.vsix`, usage, the five states,
  privacy statement, compatibility (Claude Code versions tested, OS), how it
  works and its limits (it reads undocumented files and may need an update when
  Claude Code changes), roadmap (other agents), contributing, licence. Badges
  only for things that are real (CI, release, licence).
- `CHANGELOG.md` (Keep a Changelog), semantic versions, tagged releases with the
  `.vsix` attached.
- `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue
  and pull-request templates.
- CI on GitHub Actions: lint, type-check, tests, package the `.vsix`.
- Extension manifest polish: icon, display name "Agent Rollcall", description,
  categories, keywords, repository and bugs links.
- Repository description and topics set on GitHub.
- Code, commits (Conventional Commits) and docs in English.

Creating the GitHub repository and pushing are outward-facing: do them only
after the owner confirms.

## 12. Reference material

Three anonymised mockups exist outside this repository until two of them are
copied in (`panel-layout.html`, `panel-cards-v2.html`, `panel-preview-v3.html`). The
chosen direction is `panel-cards-v2.html` for layout and
`panel-preview-v3.html` for preview, progress and status bar, with model ·
effort · tokens restored to the card footer as in `panel-cards-v2.html`.

Copy `panel-cards-v2.html` and `panel-preview-v3.html` into this repository
under `docs/design/mockups/` as the layout reference, after re-checking that
they hold only invented data (their UI text is Turkish; that is fine for a
reference). The README's hero screenshot is not taken from the mockups: it is a
capture of the real extension running against the synthetic fixtures.
