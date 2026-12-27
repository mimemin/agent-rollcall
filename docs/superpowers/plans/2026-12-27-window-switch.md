# Going to another window Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A click on another window's card or folder heading, a status bar tab, or a key brings that window to the front, without reloading any window.

**Architecture:** Each window registers itself in `<globalStorage>/windows/`. Pure functions find the registered window a session or folder belongs to. The extension host switches with `vscode.openFolder` + `forceNewWindow: true` and leaves a request file the target window answers by opening the session.

**Tech Stack:** TypeScript, VS Code API, Vitest, esbuild (all as the repository has them). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-window-switch-design.md`

## Global Constraints

- The only switch call is `vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target), { forceNewWindow: true })`, and only for a `target` taken from a fresh registry entry of another window. No `updateWorkspaceFolders`.
- No `child_process`, no network, nothing written outside the extension's global storage.
- Files outside `src/view/` and `src/extension.ts` import `vscode` as a type at most; `src/state/windowRegistry.ts`, `src/tools/windowTarget.ts` and `src/view/windowTabs.ts` are pure.
- Shared code names no tool (`test/unit/toolBoundary.test.ts`).
- Every string in English and Turkish (`src/view/strings.ts`); every `%key%` in both `package.nls.json` and `package.nls.tr.json`.
- Tests and docs use invented data only: `C:\work\webshop`, `C:\work\webshop-api`.
- Refresh 5 000 ms, stale after 15 000 ms, a request is good for 10 000 ms.
- Keys: `alt+1`…`alt+9`, `ctrl+alt+pagedown`, `ctrl+alt+pageup`, each `when: config.agentRollcall.windowTabs.enabled`.
- Code, comments, docs and commits in English; Conventional Commits; a line under `Unreleased` in `CHANGELOG.md`.

## Review Focus

1. A registry file that is half-written, not JSON, or the wrong shape: that window is absent, nothing throws, the next refresh brings it back. (Task 1)
2. A window that crashed and left its file: gone after 15 s; no switch is ever attempted to it. (Task 1, Task 2)
3. Nested folders: a session in `C:\work\webshop\api` with windows on `C:\work\webshop` and `C:\work\webshop\api` goes to the deeper one; this window is never its own target. (Task 2)
4. A stale or foreign request: older than 10 s, for a record the window does not hold, or malformed. It is deleted and nothing opens. (Task 1, Task 5)
5. The storage folder cannot be created or watched: the extension activates, the panel works, there are no tabs. (Task 1, Task 5)

---

### Task 1: The window registry

**Files:**
- Create: `src/state/windowRegistry.ts`, `test/unit/windowRegistry.test.ts`

**Interfaces:**
- Consumes: `comparable` (`src/tools/folders.ts`), `Disposable` (`src/sources/sessionSource.ts`).
- Produces:

```ts
export const REFRESH_MS = 5_000;
export const STALE_MS = 15_000;
export const REQUEST_MS = 10_000;
export interface WindowSelf { target: string; folders: string[]; name: string }
export interface WindowEntry extends WindowSelf { key: string; since: number; at: number }
export interface RegistryOptions { now?: () => number; refreshMs?: number; platform?: NodeJS.Platform }
export class WindowRegistry {
  constructor(dir: string, options?: RegistryOptions);
  /** This window's key; undefined when it has no target. */
  readonly selfKey: string | undefined;
  /** Registers `self` (undefined: read only), reads, and keeps both fresh. Never rejects. */
  start(self: WindowSelf | undefined): Promise<void>;
  /** The fresh entries as last read, this window's included, by `since` then `key`. */
  windows(): WindowEntry[];
  /** Fires when the list (keys, names, folders) changed; a refreshed `at` alone fires nothing. */
  onDidChange(listener: () => void): Disposable;
  /** Fires with a record id another window asked this one to open. */
  onDidRequest(listener: (recordId: string) => void): Disposable;
  /** Asks the window `key` to open `recordId`. Never rejects. */
  request(key: string, recordId: string): Promise<void>;
  /** Writes this window's entry and reads the folder now. Never rejects. */
  refresh(): Promise<void>;
  /** Stops, and deletes this window's entry. A second call does nothing. */
  dispose(): void;
}
```

Entry file `<sha1(key)>.json`, request file `<sha1(key)>.open.json` holding `{ id, at }`. Writes go to a temp file and are renamed; a failed write is retried at the next refresh. `key` is `comparable(target, platform)`.

- [ ] **Step 1: Write the failing tests** (`test/unit/windowRegistry.test.ts`, each in its own temp folder, `refreshMs: 0` turns the timer off):
  - `lists a window that registered, with its key, since and at`
  - `sees another registry's window in the same folder, in the order they registered`
  - `counts two spellings of one target as one window` (win32 platform option: `C:\work\webshop` and `c:/work/webshop/`)
  - `drops a window whose file was not refreshed for 15 s` (14 999 ms listed, 15 000 ms not)
  - `keeps since across refreshes`
  - `dispose deletes the window's file, and a second dispose does nothing`
  - `a file that is not an entry (not JSON, wrong shape, null) is no window and throws nothing`
  - `fires onDidChange when a window appears or leaves, not when only at moved`
  - `hands a request to the window it was left for, once, and deletes the file`
  - `drops a request older than 10 s, and one that is malformed`
  - `a registry with no target reads the others and registers nothing`
  - `a folder that cannot be created leaves an empty list and rejects nothing`
- [ ] **Step 2:** `npx vitest run test/unit/windowRegistry.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `src/state/windowRegistry.ts`.
- [ ] **Step 4:** `npx vitest run test/unit/windowRegistry.test.ts` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(windows): each window registers itself in the extension's storage`.

### Task 2: Which window a session is in

**Files:**
- Create: `src/tools/windowTarget.ts`, `test/unit/windowTarget.test.ts`

**Interfaces:**
- Consumes: `WindowEntry` (Task 1, type only), `isInside`, `comparable`.
- Produces:

```ts
type Folders = Pick<SessionRecord, 'cwd' | 'originCwd' | 'latestCwd'>;
/** The other window holding the record's folder, deepest folder first; the start folder before the current one. */
export function windowOf(record: Folders, windows: readonly WindowEntry[], selfKey: string | undefined, platform: NodeJS.Platform): WindowEntry | undefined;
export function windowOfFolder(folder: string, windows: readonly WindowEntry[], selfKey: string | undefined, platform: NodeJS.Platform): WindowEntry | undefined;
/** Per window key, how many of `records` need the user; a record counts for the window `windowOf` gives with no self. */
export function needsYouByWindow(records: readonly SessionRecord[], windows: readonly WindowEntry[], platform: NodeJS.Platform): Map<string, number>;
```

- [ ] **Step 1: Write the failing tests:** deepest folder wins; start folder before current folder; this window is never the answer; no folder or no window gives undefined; a record with an empty folder gives undefined; counts per window use `needsYou` states only.
- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement. **Step 4:** Run — Expected: PASS.
- [ ] **Step 5:** Commit `feat(windows): find the window a session's folder is open in`.

### Task 3: The tabs' model and strings

**Files:**
- Create: `src/view/windowTabs.ts`, `test/unit/windowTabs.test.ts`
- Modify: `src/view/strings.ts`

**Interfaces:**
- Produces:

```ts
export interface WindowTab { key: string; target: string; current: boolean; text: string; tooltip: string }
/** One tab per window in the order given; empty with fewer than two windows. */
export function buildWindowTabs(windows: readonly WindowEntry[], selfKey: string | undefined, needsYou: ReadonlyMap<string, number>, strings: Strings): WindowTab[];
/** The tab `delta` away from `current`, wrapping; -1 with no tabs; from no current tab, the first or the last. */
export function nextIndex(count: number, current: number, delta: 1 | -1): number;
```

Text: `$(circle-filled) name` for this window, `$(circle-outline) name` for another, plus ` N` when N > 0 sessions of another window need the user. `$(` in a name is written `$ (`. Tooltip: the target, the line `tabs.current` or `tabs.other`, `tabs.waiting` when N > 0, and `Alt+N` for the first nine.

Strings (EN / TR): `action.switchWindow` "Go to its window" / "Penceresine git"; `group.switch` "Go to this window" / "Bu pencereye git"; `tabs.current` "This window" / "Bu pencere"; `tabs.other` "Go to this window" / "Bu pencereye git"; `tabs.waiting` "{0} waiting for you" / "{0} oturum seni bekliyor"; `switch.failed` "That window could not be brought to the front." / "Pencere öne getirilemedi."

- [ ] **Step 1: Write the failing tests:** two windows give two tabs in order with the right glyphs; one window gives none; the count shows for another window only; a name with `$(` cannot draw an icon; the tenth tab names no key; `nextIndex` wraps, handles -1 and 0 tabs.
- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement and add the strings. **Step 4:** `npx vitest run test/unit/windowTabs.test.ts test/unit/strings.test.ts` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(windows): the open windows as status bar tabs, as a model`.

### Task 4: A heading that is a button

**Files:**
- Modify: `src/webview/protocol.ts`, `src/webview/groupHead.ts`, `src/webview/render.ts` or `main.ts` (wherever messages are posted), `src/webview/styles.css`, `src/tools/windowGroups.ts`
- Test: `test/unit/protocol.test.ts`, `test/unit/render.test.ts`, the test of `groupByFolder`

**Interfaces:**
- Produces: `WindowGroup.reachable?: true`; `WebviewMessage | { type: 'switchWindow'; key: string }` (key a non-empty string of at most 4 096 characters); `groupByFolder(records, platform, repoOf, reachable?: (folder: string) => boolean)`.

A reachable heading has `role="button"`, `tabindex="0"`, the title `group.switch`, and posts `switchWindow` with its group key on click, Enter and Space. One that is not reachable is as today. Colours from `--vscode-*` only.

- [ ] **Step 1: Write the failing tests:** `parseWebviewMessage` accepts `switchWindow` with a key and refuses it without one or with a non-string; `groupByFolder` marks only the folders `reachable` says; a reachable heading is a button that posts the message; another is not focusable.
- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the three test files — Expected: PASS.
- [ ] **Step 5:** Commit `feat(view): a heading of another window goes to that window`.

### Task 5: Wiring, manifest and docs

**Files:**
- Create: `src/view/windowTabsBar.ts` (the status bar items; the only new file that calls VS Code)
- Modify: `src/extension.ts`, `package.json`, `package.nls.json`, `package.nls.tr.json`, `README.md`, `CHANGELOG.md`, `test/helpers/vscodeMock.ts` as needed
- Test: `test/unit/extension.test.ts`, `test/unit/manifest.test.ts`

Behaviour:
- `activate` starts the registry with this window's target (saved workspace file, else its single `file` folder, else none) inside a guard: a registry that fails costs the tabs only.
- The model's `check` (not `scope`'s `openable`) turns "cannot open" into `{ canOpen: true, label: strings['action.switchWindow'] }` when `windowOf` finds a window.
- `open`: when the tool cannot open the record and `windowOf` finds a window, `registry.request(key, id)` then the switch; else as today. A switch that throws shows `switch.failed` as a warning.
- `registry.onDidRequest(id)`: `set.find(id)` then the tool's `open`, never the switch.
- `switchWindow` message: the group key is a compared folder; `windowOfFolder` then the switch.
- Tabs: rebuilt on `registry.onDidChange`, on every `redraw`, and on a change of `windowTabs.enabled`; the bar recreates its items only when the tabs changed.
- Commands: `agentRollcall.switchWindow` (argument: a window key; hidden from the palette), `agentRollcall.switchWindowAt` (argument 1–9; hidden), `agentRollcall.nextWindow`, `agentRollcall.previousWindow`. All do nothing while the setting is off.
- Manifest: the four commands with titles in both languages, the keybindings, `agentRollcall.windowTabs.enabled` (boolean, default true, described in both languages), `configurationDefaults` adding the three keyed commands to `terminal.integrated.commandsToSkipShell`, `capabilities.untrustedWorkspaces.supported: true`.

- [ ] **Step 1: Write the failing tests:** manifest (commands, keys with their `when`, the setting in both languages, the two hidden commands, the terminal default, Restricted Mode); extension (a card of another registered window says "Go to its window" and a click leaves a request and calls `vscode.openFolder` with `forceNewWindow: true`; with no registered window the tool's own message shows as before; a request for this window opens the record through its tool; `switchWindow` for a registered folder switches; with the setting off no tab item exists and `nextWindow` does nothing).
- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement. **Step 4:** Run — Expected: PASS.
- [ ] **Step 5:** README (a "Windows" paragraph under Features, the keys, the setting) and CHANGELOG `Unreleased` → `Added`.
- [ ] **Step 6:** Commit `feat(windows): go to another window from a card, a heading, a tab or a key`.

### Task 6: The gates

- [ ] **Step 1:** `npm run lint && npm run typecheck && npm run check:cycles && npm test && npm run build && npm run package` — Expected: every command exits 0.
- [ ] **Step 2 (by hand, with the user):** install the package; with two windows open: tabs show in both; a card of the other window brings it to the front and shows the session; a heading does the same without opening a session; `Alt+2` works from a terminal; closing a window removes its tab within 15 s; with the setting off the tabs and keys are gone and the card click still works.
