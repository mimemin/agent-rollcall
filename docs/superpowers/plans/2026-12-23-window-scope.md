# This window's sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A window's panel, badge and status bar item list only that window's sessions, with one line that leads to the others.

**Architecture:** A pure rule (`src/tools/windowScope.ts`) splits the records by folder. It is applied only where records are drawn (view model, status bar) in `src/extension.ts`; the tools, `prune`, `reorder` and message handling keep every record.

**Tech Stack:** TypeScript 6, VS Code extension API 1.95, Vitest 5 with happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-23-window-scope-design.md`

## Global Constraints

- No `child_process`, no network, no new dependency (`test/unit/sourceGuards.test.ts`).
- Shared code (everything outside `src/sources/<tool>/` and `src/tools/<tool>/`, except the three lists) names no tool, comments included (`test/unit/toolBoundary.test.ts`).
- Every UI string exists in English and Turkish (`src/view/strings.ts`, `package.nls.json`, `package.nls.tr.json`).
- No fixed colours in the webview; theme variables only.
- `node_modules` here is a junction to another checkout: never run `npm install`, `npm ci`, `npm audit fix` or `npm version`.
- Version 0.7.0, edited by hand in `package.json` and both places in `package-lock.json`. No tag, release, PR or merge.
- Code, comments and commit messages in English. Commit by explicit path, only with the gates green.
- Gates: `npm test`, `npm run typecheck`, `npm run lint`, `npm run check:cycles`, `npm run build`. Baseline: 954 tests, all green.
- Every commit message ends with the attribution line the committing agent's own instructions give.

## Review Focus

- A session that moved into a git worktree outside the window's folder (`originCwd` inside, `cwd` outside) stays listed. (Task 2)
- A closed card whose last folder is outside the window stays listed. (Task 2)
- A record with no folder at all stays listed. (Task 2)
- A card dragged in the filtered list does not move or drop another window's card in the stored order. (Task 2)
- A status bar or badge count never includes a session the panel does not list, also while "Show" is on. (Task 2)

---

### Task 1: Readers say where a session runs now

**Files:**
- Modify: `src/model/sessionRecord.ts`, `src/sources/codex/rollout.ts`, `src/sources/codex/codexSource.ts`, `src/sources/copilot/events.ts`
- Test: `test/unit/codexRollout.test.ts`, `test/unit/codexSource.test.ts`, `test/unit/copilotEvents.test.ts`

**Interfaces:**
- Produces: `SessionRecord.latestCwd?: string` (the folder of the newest turn, where a reader records one apart from the start folder). `RolloutSummary.latestCwd?: string`. Copilot's summary `cwd` is the folder of the newest `session.start` or `session.resume`.

- [ ] **Step 1: Write the failing tests** (use each file's existing builders)
  - rollout: `'keeps the folder of the latest turn apart from the folder the thread started in'`: meta cwd `C:\work\webshop`, two `turn_context` lines with cwd `C:\work\a` then `C:\work\b` → `cwd` is `C:\work\webshop`, `latestCwd` is `C:\work\b`. A `turn_context` without `cwd` keeps the last one.
  - source: the record of such a rollout has `latestCwd: 'C:\\work\\b'`.
  - events: `'takes the folder of a resume'`: `session.start` with `context.cwd` `/w/one`, then `session.resume` with `context.cwd` `/w/two` → `cwd` `/w/two`; a resume without `context.cwd` keeps `/w/one`; a resume changes no turn state.
- [ ] **Step 2:** `npx vitest run test/unit/codexRollout.test.ts test/unit/codexSource.test.ts test/unit/copilotEvents.test.ts` → the new tests FAIL.
- [ ] **Step 3: Implement.** Both folders are cleaned as the start folder is: `clampStart(stripControl(cwd), MAX_PATH)`. Add `'session.resume'` to Copilot's `KNOWN_EVENT_TYPES`; `npm run check:formats` must report nothing new.
- [ ] **Step 4:** Gates green.
- [ ] **Step 5: Commit** `feat(codex,copilot): read the folder a session runs in now`.

### Task 2: The host lists this window's sessions

**Files:**
- Create: `src/tools/windowScope.ts`, `test/unit/windowScope.test.ts`
- Modify: `src/extension.ts`, `src/tools/toolSet.ts`, `src/view/viewModel.ts`, `src/view/sessionsViewProvider.ts`, `src/webview/protocol.ts`, `src/view/strings.ts`, `package.json`, `package.nls.json`, `package.nls.tr.json`
- Test: `test/unit/extension.test.ts`, `test/unit/toolSet.test.ts`, `test/unit/protocol.test.ts`, `test/unit/strings.test.ts`, `test/unit/manifest.test.ts`, `test/unit/viewModel.test.ts`

**Interfaces:**
- Consumes: `SessionRecord.latestCwd` (Task 1), `isInAnyFolder(path, folders, platform)` from `src/tools/folders.ts`.
- Produces:
  ```ts
  // src/tools/windowScope.ts
  export type SessionsFrom = 'thisWindow' | 'allWindows';
  export function readSessionsFrom(value: unknown): SessionsFrom; // 'allWindows' only when exactly that
  export function splitByWindow<R extends SessionRecord>(
    records: readonly R[], folders: string[], openable: (record: R) => boolean, platform: NodeJS.Platform,
  ): { mine: R[]; others: R[] }; // both keep the order given
  // src/tools/toolSet.ts
  ToolSet.settled(): boolean; // every tool finished its first read; true with no tools
  // src/webview/protocol.ts
  ViewModel.others?: { count: number; needsYou: number; shown: boolean }; // absent when no record is another window's
  WebviewMessage |= { type: 'showOthers'; value: boolean };
  // src/view/viewModel.ts
  ViewModelInputs.others?: ViewModel['others']; // passed through
  ```
- Strings (Task 3 draws them): `'empty.noneHere'` "No live sessions in this window." / "Bu pencerede açık oturum yok."; `'others.count'` "{0} sessions in other windows" / "Diğer pencerelerde {0} oturum"; `'others.count.one'` "1 session in another window" / "Diğer pencerelerde 1 oturum"; `'others.show'` "Show" / "Göster"; `'others.shown'` "Showing the sessions of every window" / "Bütün pencerelerin oturumları gösteriliyor"; `'others.hide'` "This window only" / "Yalnız bu pencere". `fillCount` accepts `'others.count'`. Add them to the PINNED table.
- Setting `agentRollcall.sessionsFrom`: `string`, enum `thisWindow`/`allWindows`, default `thisWindow`, description in both languages, listed after `viewMode`.

- [ ] **Step 1: Write the failing tests**
  - `windowScope.test.ts`, one `it` per spec rule: folderless window → all mine; `state: 'closed'` outside → mine; openable outside → mine; no `cwd`/`originCwd`/`latestCwd` → mine; subfolder → mine; sibling folder with the same prefix (`webshop-2`) → others; `originCwd` inside and `cwd` outside → mine; `originCwd` outside and `cwd` inside → others; `latestCwd` inside and `cwd` outside → mine; `latestCwd` outside and `cwd` inside → mine; win32 drive-letter case ignored; order kept.
  - `toolSet.test.ts`: `settled()` is false while one tool is loading even when another has records.
  - `protocol.test.ts`: `{type:'showOthers', value:true}` parses; a non-boolean `value` is refused.
  - `extension.test.ts` (two sessions, the second with `cwd: 'C:\\work\\other'`, window folder `C:\work\webshop` built as the file's `folder()` helper does):
    `'lists this window\'s sessions and counts the others'` → `records` is the first only, `others` is `{count:1, needsYou:N, shown:false}`;
    `'shows the others on request, and counts them in neither badge nor status bar'` → after `send({type:'showOthers', value:true})` both are listed, `others.shown` true, the view's badge and the status bar text are what they were;
    `'lists every window\'s sessions when the setting says so'` → both listed, `others` undefined; changing the setting while shown takes effect without reload and resets `shown`;
    `'keeps another window\'s place in the card order through a drag'` → stored order in `state.json` keeps the hidden id at its slot;
    change `'does not remember a session this window cannot open'` to expect no record, `others.count` 1, and still nothing remembered.
- [ ] **Step 2:** Run those files → the new tests FAIL.
- [ ] **Step 3: Implement.**
  - A record's folders are `originCwd ?? cwd` and `latestCwd`, empty ones dropped.
  - `extension.ts`: window folders are the `file`-scheme `workspaceFolders`' `fsPath`; `openable` is `set.checkCanOpen(record, strings).canOpen`; `showingOthers` is a variable of the activation, false again when `sessionsFrom` changes. One helper splits, used by the model and by `updateStatus`. `loaded` is `mine.length > 0 || set.settled()` (`set.loaded()` for the model while others are shown). `prune`, `reorder`, `handleMessage`'s lookups and the tools stay on all records.
  - `sessionsViewProvider.ts`: the badge is `needsYouCount(model.records)` less `model.others.needsYou` while `others.shown`.
- [ ] **Step 4:** Gates green.
- [ ] **Step 5: Commit** `feat: list only this window's sessions, in the panel and the status bar`.

### Task 3: The line, the empty text, the documents, 0.7.0

**Files:**
- Modify: `src/webview/render.ts`, `src/webview/styles.css`, `README.md`, `CHANGELOG.md`, `docs/design/open-here.md`, `docs/superpowers/specs/2026-11-11-agent-rollcall-design.md` (a one-line pointer at §5.14), `package.json`, `package-lock.json`
- Test: `test/unit/render.test.ts`

**Interfaces:**
- Consumes: `ViewModel.others`, the `showOthers` message and the strings of Task 2.

- [ ] **Step 1: Write the failing tests** in `render.test.ts`:
  - no `others` → no line;
  - `{count:6, needsYou:1, shown:false}` → line text "6 sessions in other windows · 1 needs you" and a button "Show" that posts `{type:'showOthers', value:true}`;
  - `needsYou:0` → no second part; `count:1` → the singular;
  - `shown:true` → "Showing the sessions of every window" and "This window only" posting `value:false`;
  - `loaded:false` → no line;
  - no records and `others` not shown → empty text "No live sessions in this window." (whatever `homeFound` and `lookedFor` say);
  - the line sits after the cards and before the idle strip, and a later model updates it in place (the same button node, keeping focus).
- [ ] **Step 2:** `npx vitest run test/unit/render.test.ts` → FAIL.
- [ ] **Step 3: Implement.** A `div.others` with a `span` and a real `button.others-toggle`, between `cardList` and the idle strip. Styles: `var(--meta-size)`, description foreground, the button in `var(--vscode-textLink-foreground)` with the idle toggle's hover and a visible focus outline like the other controls; wraps on a narrow panel; readable in rows mode.
- [ ] **Step 4: Documents.** README: the opening lines, the status bar paragraph, the "other window" paragraph, "Which sessions are listed", the settings list and the current build line all say what is listed now, the `sessionsFrom` setting and the known limits of the spec. CHANGELOG: `## [0.7.0] - 2026-12-23`, "Not published.", a `### Changed` entry. The `package.json` description says each window lists its own sessions. open-here.md's first sentence. Version 0.7.0.
- [ ] **Step 5:** Gates green.
- [ ] **Step 6: Commit** `feat(view): say how many sessions other windows have; 0.7.0`.
