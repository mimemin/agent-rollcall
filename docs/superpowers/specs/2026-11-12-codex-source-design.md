# Codex as a second source — design

Date: 2026-11-12
Status: built on macOS (2026-11-17); waiting for the owner's acceptance on Windows
Builds on: `2026-11-11-agent-rollcall-design.md` (called "the v1 design" below)

## Changes after the spike (2026-11-17)

The spike on real sessions (§9 step 2, findings in `docs/design/codex-internals.md`) changed four points of this
design. Where the sections below disagree with this list, this list wins.

1. **§5.1 — which sessions are listed:** filter on `session_meta.originator`, not `source`. Codex wrote
   `source: vscode` for the terminal UI run in VS Code's terminal too. Listed: `codex-tui` and `codex_vscode`;
   every other originator is hidden.
2. **§5.2 — Waiting for you: Owner decision, 2026-11-17** ("Bence de gösterelim"). Codex does leave a trace of an
   approval wait: the command is written with `sandbox_permissions:"require_escalated"` before Codex asks, and no
   output follows until the user answers. A running turn whose last command is such a request reads
   *Waiting for you*. This replaces "the limit" of §5.2.
3. **§7 — live signal:** the lock file exists only while Codex keeps the thread loaded, so no lock probing is
   needed. The 12-hour fallback stays, for a lock a crash may leave behind. Loaded means: the terminal UI runs (the
   lock goes about a minute after it exits), or the conversation is the one in front of the Codex side bar. After a
   window reload the extension reloads a conversation only when the user sends it a message (README, "Supported
   tools").
4. **§7 — title:** `session_index.jsonl` holds the thread name Codex gives; the first user message is the
   fallback. No SQLite.

The terminal match of §5.5 works as designed, by VS Code's shell integration; a `codex` started before the
extension (re)started is not matched.

Throughout this document, **Owner decision** marks something the owner said or
confirmed. **Design call** marks a choice made while writing the design that the
owner has seen but may still overturn. **Builder's call** is left to whoever
builds it. **Unverified** marks a fact taken from reading the tool's source code
that nobody has yet seen on a real session.

## 1. Why this exists

Agent Rollcall shows every live Claude Code session as a card. The repository
is going public, and the owner wants people who use other AI coding tools to get
the same panel. The owner keeps using Claude Code only; this work is for the
other users of a public project.

The tools are added one at a time (**Owner decision**): one tool is built, the
owner sees it working in their own VS Code window and says so, and only then
the next one starts. The order is **Codex first, GitHub Copilot second**
(**Owner decision**). Copilot is more widely installed, but its session storage
is in the middle of a change (two layouts, the old one removed in February
2027), while Codex writes one line per event to a plain file and marks a live
session with a lock file.

This document covers Codex only, plus the one-time work of separating the parts
of the extension that still assume Claude Code.

## 2. Goals

1. A live OpenAI Codex session appears as a card beside the Claude Code cards,
   with the same card, the same preview and the same rules.
2. A glance tells which tool a card belongs to.
3. Everything outside a tool's own folder stops naming a tool. After this work,
   adding Copilot means adding one more tool folder; the panel, the status bar,
   the storage and the shared view code do not change.
4. Claude Code behaves exactly as before. A user who has only Claude Code
   notices three additions and nothing else: the logo on the card, a "Tool" row
   in the preview, and the new settings. Reworded texts keep their meaning.
5. The README says plainly what the Codex card can and cannot show.

## 3. Non-goals

- GitHub Copilot or any third tool. Not started before the owner has accepted
  Codex in their window.
- *Waiting for you* for Codex (§5.2).
- Opening a given Codex conversation in the Codex VS Code extension. That
  extension has no command for it (§5.5).
- Subagent and background-command lines for Codex. Nothing in a Codex session
  file was found to carry them.
- *Closed* cards for Codex (the v1 design's §5.4a). A Codex session that ends
  leaves the panel.
- Reading compressed session files (`.jsonl.zst`) and archived sessions.
- Publishing to the VS Code Marketplace or Open VSX. Publishing is a release
  step taken on the owner's word. This work must only not stand in its way: no
  proposed API, nothing that works in Microsoft's build alone. The README says
  "tested on VS Code; expected to work in VS Code forks" (**Design call**).

## 4. Anti-goals

All anti-goals of the v1 design stay in force. For Codex they read:

- **Writing anywhere under the Codex home** (`~/.codex`): no hook, no `notify`
  entry, no change to `config.toml` or `hooks.json`, no file of our own there.
  **Owner decision: no hooks.** The extension never writes into another tool's
  files, not even when the user would agree to it.
- **Reading credentials.** Never open `auth.json` or any other file under the
  Codex home that is not named in §7.
- **Starting a Codex process**: no `codex resume`, no `codex app-server`, no
  command sent to the Codex extension that starts a new conversation as a way
  of "opening" one.
- **A process list or a shell.** No `powershell.exe`, no `ps`, no `tasklist`,
  no native module.
- **A guessed state.** Silence is not a signal. The extension never turns
  "nothing was written for N seconds" into *Waiting for you* (§5.2).
- **Changing Claude Code behaviour while separating the shared parts.** The
  existing tests keep passing; a test changes only because the code it names
  moved, never because behaviour changed.
- **Cards that move by themselves**, guessed numbers, network calls, real data
  in the repository: unchanged from the v1 design.

The owner was asked what would bother them most if it got worse and gave no
answer of their own; this list is the v1 list carried over, and the Codex lines
are **design calls** except where marked.

## 5. What the user sees

### 5.1 Which Codex sessions are listed — Design call

Every live Codex session on this machine that a person is talking to: the Codex
CLI running in a terminal, and the Codex VS Code extension (`openai.chatgpt`).
The session file names its origin (`session_meta.source`: `cli`, `vscode`,
`exec`, …). `cli` and `vscode` are listed; `exec` and every other value are
hidden, as headless Claude Code runs are.

As with Claude Code, a session is listed whichever VS Code window or terminal
it runs in.

### 5.2 States — Owner decision on the limit

A Codex card uses four of the existing states:

| State | Meaning | Derived from |
| --- | --- | --- |
| Working | A turn is running | the session is live and its last `task_started` has no later `task_complete` or `turn_aborted` |
| Your turn | The turn ended and the user has not seen the last message | live, turn ended, last agent message newer than the seen mark |
| Unanswered question | Seen, and the last message ends with a question | the shared rule of the v1 design's §5.4b |
| Idle | The turn ended and was seen | live, nothing new |

The shared decision table (`deriveState`) decides; the Codex source only
supplies its inputs. The "· question" mark, the seen mark, the set-aside mark,
the idle line and the status bar count work for Codex cards without any
Codex-specific rule.

**The limit.** While Codex waits for the user to approve a command, its card
says *Working*. Codex does not write the approval request to its session file;
the only way to learn of it is a hook that Codex runs, and installing one means
writing into Codex's settings. The owner chose the limit over the hook
(**Owner decision**, 2026-11-12: "'seni bekliyor' durumu hook olmadan olsun").
The README states the limit in the supported-tools table.

If the spike on real sessions (§9) finds a trace of the approval wait that
Codex itself writes to disk, bring it to the owner before using it. Do not ship
a heuristic.

*Waiting on subagents*, *Waiting on background work* and *Closed* are not
produced by the Codex source.

### 5.3 What the card carries

| Field | Codex | Source |
| --- | --- | --- |
| Title | yes | see §7, "Title" |
| Last output | yes | the last agent message |
| Activity while working | only if the spike finds the running tool call in the file | `response_item` function calls; **unverified** |
| Progress | yes, when the session keeps a plan | the last `update_plan` call: steps and their status |
| Branch | yes | `session_meta.git.branch` |
| Working folder | yes | `session_meta.cwd` |
| Model · effort | yes | the last `turn_context` |
| Tokens | yes | the last `token_count` |
| Peer name | no | Codex has none |
| Subagents | no | Codex has none that the file shows |

A field the file does not give is absent, never invented.

Two shared displays assume Claude Code today and must become per tool, not per
missing value, so that Claude Code cards do not change:

- The preview shows the peer-name row with "unknown" when a name is missing.
  For a tool that has no peer names the row is left out; a Claude Code session
  without a name keeps its "unknown".
- A record without a subagent token total is shown as "not counted yet": a `+`
  after the card's token figure and a "Subagents not counted yet" line in the
  preview. A tool without subagents shows neither.

### 5.4 Which tool a card belongs to — Owner decision

Each card shows its tool's logo, in colour, at the top right beside the age
(**Owner decision**, chosen on mockups as option "C2": first the tool's name
was shown, the owner asked for the logo instead, in colour, "ayırt etmek daha
kolay olur").

- Size 14 px. Tooltip and accessible name: the tool's name ("Claude Code",
  "Codex").
- Colours used in the accepted mockup: Claude Code `#D97757`, Codex `#19C39C`.
  The green is our choice for telling the cards apart, not a brand colour.
  The colours belong to the tool's definition and reach the drawing as an
  attribute set from code. The stylesheet keeps taking every colour from the
  theme, and the existing guard test for that stays as it is.
- Drawings: the single-path marks `claude` and `openai` from Simple Icons
  (CC0), inlined in the webview. No remote resource, no image file fetched at
  run time.
- The logo is always shown, also when every card belongs to the same tool
  (**Design call**: a card must not change its look when a second tool
  appears).
- In the one-line rows layout the logo sits beside the time (**Design call**).
- In a high-contrast theme the logo takes the text colour (**Design call**).
- The tool is never told by colour alone: the two drawings differ in shape, and
  the preview has a text row "Tool" with the name (**Design call**).
- The status bar hover is unchanged (**Design call**).

These are the only fixed colours in the panel. Everything else keeps coming
from the VS Code theme (the v1 design's §5.7).

The README's Trademarks section gains one sentence when the logos ship: the
logos identify the tools, come from Simple Icons, and belong to their owners.
The owner accepted showing them; a rights holder who objects opens an issue.

### 5.5 Clicking a Codex card

A click marks the card seen, as for any card. Where it then goes:

- **A CLI session in a terminal of this window:** that terminal is shown.
  Matching a session to a terminal must not use a process list (§4). The route
  to try: VS Code's shell integration reports the command line a terminal runs
  and its working folder; a terminal that started `codex` in the session's
  folder at about the session's start time is the session's terminal.
  **Design call**, the mechanism is the builder's call within §4.

  The rule is *never the wrong terminal*. A match is made only when it is
  unambiguous. Partial coverage is accepted: a session started before the
  extension was listening, a terminal without shell integration, or two `codex`
  runs that cannot be told apart get the explanation below instead of a jump.
  Keeping a match across a window reload (the terminal's shell process
  survives one) is worth trying and is the builder's call. Drop the jump for
  CLI sessions only if the spike (§9) shows that even the plain case, `codex`
  typed into a new PowerShell terminal of this window, cannot be matched.
- **A session of the Codex VS Code extension:** when that extension is
  installed in this window and the session's folder is one of this window's
  workspace folders (the rule Claude Code sessions follow today), the Codex
  side bar is opened (`chatgpt.openSidebar`). It shows whichever conversation
  the user had open there; no command selects a given one. The action's label
  says "Open Codex", not "Go to session". A session of another window gets the
  explanation, not this window's side bar.
- **Anything else** (a terminal of another window, a terminal that could not be
  matched, the extension missing): nothing is opened and the action says why,
  as the v1 design does for Claude Code sessions this window cannot open.

Never start a process to open a session (§4).

### 5.6 "Seen" for Codex — Design call

A Codex card is marked seen by a click on the card and by *Mark as seen*.
If the terminal match of §5.5 is reliable, switching to that terminal from
elsewhere also marks it seen, as switching to a Claude Code tab does. A Codex
extension session has no tab or command that tells which conversation is in
front, so it has the two explicit actions only.

### 5.7 Settings — Design call

- `agentRollcall.codexHome`: the folder that holds Codex's data. Empty by
  default: the `CODEX_HOME` environment variable if set, else `.codex` in the
  user's home folder. Mirrors the existing `agentRollcall.claudeHome`.
- One on/off setting per tool, both on by default. Names are the builder's
  call; they must read as a pair in the Settings UI.
- A tool whose folder does not exist shows nothing and raises no message. The
  empty view's "data was not found" message appears only when no enabled tool's
  folder exists, and names the tools that were looked for.
- A settings change takes effect without a window reload, as `claudeHome` does
  today.

### 5.8 Text

Every user-facing text that names Claude Code although it applies to any tool
is reworded or takes the tool's name as a parameter, in English and Turkish.
The manifest description and keywords name both tools. The README gains a
supported-tools table: tool, what the card shows, what it does not.

## 6. Structure

Today one source is created in `extension.ts`, and shared code knows Claude
Code in at least these places:

- opening a session (`view/openSession.ts`) and the "can this window open it"
  check that `view/viewModel.ts` applies to every record;
- tab-seen tracking (`view/tabSeen.ts`);
- closed sessions (`state/closedSessions.ts`);
- the start-up code (`extension.ts`: one home folder, one "found" flag, one
  "official extension installed" flag), and the single `homeFound` flag and
  fixed "Claude Code data was not found" message that reach the webview
  (`webview/protocol.ts`, `webview/render.ts`);
- the texts (`view/strings.ts`);
- the peer-name row and the subagent token handling in `webview/card.ts` and
  `webview/preview.ts` (§5.3);
- the token model (`TokenTotals` in `model/sessionRecord.ts` requires all four
  parts; §7, "Tokens");
- comments and test helpers that describe a field in Claude Code's terms.

The list is a starting point, not a boundary: the guard test of §10 is what
finds the rest. The model name shortening in `model/format.ts` strips a
`claude-` prefix and lets other ids through; that already works for both.

**Owner decision:** these parts are separated together with the first new
tool, not later ("kesinlikle böyle olsun").

The target shape:

- A **tool** is everything the extension knows about one product: its reader
  (the existing `SessionSource`), how one of its sessions is opened, how "the
  user is looking at it" is detected if at all, whether it has closed cards,
  its display name and its logo.
- Shared code holds a list of tools and asks each one. It contains no tool's
  name, extension id, command id, tab type or folder.
- The records of all enabled tools are shown as one list. Order, seen marks,
  set-aside marks, the idle line, the badge and the status bar treat them
  alike. A record's id already starts with its source (`claude-code:…`,
  `codex:…`).
- One tool failing (unreadable folder, a format it does not know) degrades that
  tool's cards only.
- "Loaded" means every enabled tool finished its first read or has no folder.
  The first cards are drawn as they arrive, as today.

File layout, interface names and whether the tool-specific VS Code code lives
beside the reader or in its own folder are the **builder's call**. The test of
the result: Copilot can be added without editing a shared file other than the
list of tools, the strings and the manifest.

Do the separation first, with Claude Code as the only tool and the whole suite
green, then add Codex.

## 7. The Codex source — what is known

From reading the source of `openai/codex` on 2026-11-12, not from a running
session: **everything in this section is unverified until the spike of §9.**
Codex was not installed on the owner's machine when this was written. The file
formats are internals and can change with any Codex update: parse defensively,
an unreadable field becomes "unknown", an unrecognised file degrades one card.

**Home:** `$CODEX_HOME`, else `~/.codex` (`%USERPROFILE%\.codex` on Windows).

**Session files ("rollouts"):**
`sessions/YYYY/MM/DD/rollout-<timestamp>-<threadId>.jsonl`, JSON lines, one
write and flush per line. Files older than seven days are recompressed to
`.jsonl.zst`; those are not read (§3).

**Live signal:** `thread-writer-locks/<threadId>.lock`, held by the writing
process with a file lock. How a reader without a native module tells a held
lock from a file left behind is the first question of the spike. Acceptable
answers, in order of preference: the lock itself can be probed from Node on
Windows, macOS and Linux; or the lock file exists only while the session runs.
If neither holds, **design call**: a session counts as live while its lock file
exists and its session file was written in the last 12 hours, and the README
says that a Codex session closed without being read can stay on the panel for
that long.

**Lines used:**

- `session_meta`: `cwd`, `source` (`cli` | `vscode` | `exec` | …),
  `git.branch`.
- `turn_context`: `model`, `effort`.
- `event_msg` with type `task_started`, `task_complete` (carries
  `last_agent_message`), `turn_aborted`, `agent_message`, `token_count`
  (`info.total_token_usage`).
- `response_item` function call `update_plan` with `{plan: [{step, status}]}`.

**Not in the file:** approval requests, requests for user input, the start of
a command.

**Title — Design call.** The start of the session's first user message, cut to
one line. Codex keeps a title in a SQLite database (`state_5.sqlite`); it is
not read, because that needs a database reader and an internal schema. If the
spike finds a title in a plain file (`session_index.jsonl` is a candidate), use
it.

**Tokens — Design call.** The card shows the session's total as Codex reports
it. The preview breaks it down into the parts Codex gives; a part Codex does
not report (a cache-write figure, for one) is left out of the breakdown, not
shown as zero. The shared token model requires all four parts today, so it
changes to let a part be absent; what a Claude Code card and preview show must
not change by it. Do not double count cached input if the total already
includes it: settle this on a real sample.

**Performance.** The rules of the v1 design's §7 apply: read incrementally
from the last offset, watch instead of re-reading, stay responsive with 20 live
sessions. Find the session files of the live threads without walking every
date folder on each refresh.

**Reference parsers** (read, do not copy code under a licence that MIT cannot
take): tokscale, agentsview, ccusage each read Codex rollouts.

## 8. Privacy and safety

Unchanged from the v1 design, extended to Codex: no network, read-only on the
tool's files, transcript text inserted as text, nothing stored but ids, times,
order, settings and token totals.

## 9. Build order

Constraints a plan must respect.

**Branch — Design call.** The work is on `feature/codex-source`, in its own
worktree, started from the tip of `feature/v1`. Version 1 is not yet accepted
as a whole and may still receive fixes on `feature/v1`; those are merged into
this branch as they land, and this branch merges back only after the owner has
accepted Codex. The CHANGELOG entry goes under "Unreleased"; the version number
is chosen at release, by the owner.

1. **Separate the shared parts** (§6) with Claude Code as the only tool. Whole
   suite green, no behaviour change, one acceptance check by the owner on a
   package built from this branch: their Claude Code panel looks and behaves as
   before.
2. **Spike on real Codex sessions.** The owner installs the Codex CLI and the
   Codex VS Code extension on this machine and signs in with a free ChatGPT
   account; installing and signing in are the owner's steps. Then a few cheap
   real requests. Settle, from the files: the live signal, the line shapes of
   §7, whether the extension writes the same files as the CLI, the title, the
   token fields, whether a running tool call is visible, whether an approval
   wait leaves any trace, and the terminal match of §5.5. Write the findings to
   `docs/design/codex-internals.md`, as `claude-code-internals.md` does for
   Claude Code.
3. **Synthetic fixtures** shaped like the verified files, with invented
   content (the `webshop` project of the existing fixtures). No real session
   text enters the repository.
4. **The Codex reader**, test-first against the fixtures, then opening and
   seen, then the logo and the settings, then README, CHANGELOG and manifest.

If step 2 contradicts §7 in a way that changes what the user sees (for example
the extension's sessions are not on disk at all), stop and bring it to the
owner. The same holds if the free account cannot produce the sessions the
spike needs: paying for a plan or an API key is the owner's decision.

## 10. Testing and acceptance

- Unit tests from fixtures: each state of §5.2, a session with a turn in
  progress, an aborted turn, a headless session (hidden), a lock left behind, a
  missing or malformed line, an unknown `source`, a compressed file (skipped),
  no Codex folder.
- Tests that the shared code names no tool (for example: no tool's extension
  id, command id or folder name outside the tool folders).
- The existing suite stays green.
- **Acceptance in the owner's own window (Owner decision):** a report with
  screenshots is not enough.
  1. A Codex CLI session started in a terminal appears as a card with the Codex
     logo within a few seconds.
  2. It reads *Working* during a turn and *Your turn* when the turn ends.
  3. Clicking it shows its terminal (a session started in a new terminal of
     this window, after the extension loaded); the card becomes seen.
  4. A Codex extension session of this window appears; its action opens the
     Codex side bar.
  5. A message ending in a question, seen and not answered, stays as
     *Unanswered question*.
  6. Model, effort, branch, tokens and plan progress match what Codex shows.
  7. With Codex switched off in the settings its cards go; Claude Code cards
     are untouched. With no Codex folder nothing changes and no message
     appears.
  8. Claude Code cards carry their logo and otherwise behave as before.
  9. `~/.codex` holds no file written by the extension.

Platform: built and accepted on Windows, as the v1 design states.

## 11. What is left to the builder

- All names: files, folders, interfaces, settings keys (within §5.7).
- How the tools' records are merged and how per-tool errors are reported.
- The terminal-matching mechanism, within §4.
- How live session files are located quickly.
- The exact wording of the new and reworded texts, in both languages; the
  Turkish follows the existing strings' register.
- Where the logo paths live and how the webview receives them.
