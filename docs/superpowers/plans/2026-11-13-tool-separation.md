# Tool Separation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put everything Agent Rollcall knows about Claude Code behind a `Tool`, so that a second tool is one more folder, and show each card's tool as a coloured logo.

**Architecture:** A pure catalog (`src/tools/catalog.ts`) describes each tool for both the extension host and the webview: name, logo, what its sessions have. A host-side `Tool` (`src/tools/tool.ts`) owns a tool's reader, its opening, its "seen" detection and its closed sessions; `extension.ts` keeps a `ToolSet` of the enabled tools and no longer names any product. Claude Code is the only `Tool` built here; the catalog already carries Codex's entry so the per-tool display rules are tested with a second tool.

**Tech Stack:** TypeScript (strict), VS Code extension API 1.95, vitest + happy-dom, esbuild, eslint. No runtime dependency.

**Spec:** `docs/superpowers/specs/2026-11-12-codex-source-design.md` — this plan implements §5.4 (logo), §5.7 (settings, the Claude Code half), §5.8 (text), §6 (structure) and step 1 of §9. The Codex reader, opening and "seen" for Codex (§5.1–5.3, §5.5, §5.6, §7), the `codexHome` and Codex on/off settings, the token model with absent parts (§7 "Tokens") and the manifest and README texts that name Codex wait for the spike on real sessions (§9 step 2) and get their own plan.

## Global Constraints

- Claude Code behaviour does not change. An existing test changes only because the code it names moved or an input changed shape, never because behaviour changed. The three additions a Claude Code user sees: the logo, a "Tool" row in the preview, the on/off setting.
- Storage stays where it is: `state.json` and `token-cache.json` in the global storage folder, workspace state key `closedSessions`, global state key `openClosedInTab`. A user's remembered order, seen marks and closed sessions survive the update.
- No network, no `child_process`, no shell, no new dependency (`test/unit/sourceGuards.test.ts`).
- The stylesheet takes every colour from the theme; that guard test is not edited. The two logo colours live in TypeScript.
- Fixed values from the spec: logo size 14 px; Claude Code `#D97757`; Codex `#19C39C`; drawings are the single paths of `docs/design/logos/claude.svg` and `docs/design/logos/openai.svg` (Simple Icons v16.37.0, CC0), unchanged, on a 24×24 grid.
- Every UI string exists in English and Turkish (`src/view/strings.ts`); every manifest text in `package.nls.json` and `package.nls.tr.json`. Product names are never translated.
- No real data: tests use the invented project `webshop` (`test/unit/repoHygiene.test.ts`).
- Transcript text is inserted as text; the webview never builds HTML from strings.
- Gates before every commit, chained so a red one stops it: `npm run typecheck && npm run lint && npm test`.
- Commit by explicit path (`git commit <paths> -m …`), Conventional Commits, English.

## Review Focus

1. **Every tool switched off in the settings.** The view says so in words (`empty.noTools`), the status bar is quiet, nothing throws. Test in Task 4.
2. **One tool's reader fails.** A tool whose `start()` or `refresh()` rejects, or whose `getRecords()` throws, costs only its own cards; the view still leaves "loading". Test in Task 2.
3. **A tool switched off and on again without a reload.** Its cards go and come back, and they come back in their remembered order: pruning must not forget the ids of a tool that reported nothing. Tests in Tasks 2 and 4.
4. **A record whose `source` is not in the catalog.** The card and the preview draw without a logo and without a "Tool" row; nothing throws. Test in Task 5.
5. **State written by the version before this change.** A workspace that remembered closed sessions under `closedSessions` still shows them as closed cards. Test in Task 3.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/tools/toolInfo.ts` (new) | `ToolInfo`: what host and webview know about a tool. Pure. |
| `src/tools/claude/info.ts` (new) | Claude Code's `ToolInfo`, with its model-name shortening. Pure. |
| `src/tools/codex/info.ts` (new) | Codex's `ToolInfo`. Pure. |
| `src/tools/catalog.ts` (new) | The list of `ToolInfo`s and `toolInfo(source)`. Pure; the webview imports it. |
| `src/tools/tool.ts` (new) | `Tool`, `ToolHost`, `ToolFactory`, `OpenCheck`. Types only. |
| `src/tools/toolSet.ts` (new) | The enabled tools as one: records, lookup, loaded, found. Pure. |
| `src/tools/index.ts` (new) | The list of `ToolFactory`s. Imports the tools' host code. |
| `src/tools/claude/claudeTool.ts` (new) | Claude Code as a `Tool`: wires reader, closed sessions, opening, tab-seen to VS Code. |
| `src/tools/claude/openSession.ts`, `tabSeen.ts`, `closedSessions.ts` | Moved from `src/view/` and `src/state/`, logic unchanged. |
| `src/extension.ts` | Shared wiring only: store, view, status bar, commands, the tool set. |
| `src/view/viewModel.ts`, `src/webview/protocol.ts`, `render.ts` | The open check is passed in; the empty state names the tools looked for. |
| `src/webview/toolLogo.ts` (new) | Builds a tool's logo element. |
| `src/webview/card.ts`, `preview.ts`, `idle.ts`, `styles.css` | Logo, "Tool" row, per-tool peer-name and subagent rules. |
| `test/unit/toolBoundary.test.ts` (new) | Shared code names no tool. |

`src/sources/claude/` (the reader) stays where it is.

---

### Task 1: The tool catalog

**Files:**
- Create: `src/tools/toolInfo.ts`, `src/tools/claude/info.ts`, `src/tools/codex/info.ts`, `src/tools/catalog.ts`
- Modify: `src/model/format.ts` (remove `shortModel`), `src/webview/card.ts:2,246` (use the tool's shortening)
- Test: `test/unit/catalog.test.ts` (new), `test/unit/format.test.ts` (the `shortModel` block moves out)

**Interfaces:**
- Produces:

```ts
// src/tools/toolInfo.ts
export interface ToolInfo {
  /** The `source` of the tool's records, e.g. 'claude-code'. */
  readonly id: string;
  /** The product's name as its maker writes it; never translated. */
  readonly name: string;
  /** A single-path drawing on a 24×24 grid, and the colour it is drawn in (#RRGGBB). */
  readonly logo: { readonly path: string; readonly colour: string };
  /** Whether the tool's sessions carry a peer name. */
  readonly peerNames: boolean;
  /** Whether the tool's sessions have subagents whose tokens are counted apart. */
  readonly subagents: boolean;
  /** A model id as a card shows it; left out when the id is shown as it is. */
  readonly shortModel?: (model: string) => string;
}
// src/tools/claude/info.ts
export const CLAUDE_INFO: ToolInfo;   // id 'claude-code', name 'Claude Code', colour '#D97757', peerNames true, subagents true, shortModel = today's format.ts function
// src/tools/codex/info.ts
export const CODEX_INFO: ToolInfo;    // id 'codex', name 'Codex', colour '#19C39C', peerNames false, subagents false, no shortModel
// src/tools/catalog.ts
export const TOOLS: readonly ToolInfo[];                         // [CLAUDE_INFO, CODEX_INFO]
export function toolInfo(source: string): ToolInfo | undefined;  // by id
export function cardModel(source: string, model: string): string; // the tool's shortModel, else the id unchanged
```

- [ ] **Step 1: Write the failing tests** in `test/unit/catalog.test.ts`:

```ts
it('lists Claude Code and Codex with the colours of the accepted mockup', () => {
  expect(TOOLS.map((t) => [t.id, t.name, t.logo.colour])).toEqual([
    ['claude-code', 'Claude Code', '#D97757'],
    ['codex', 'Codex', '#19C39C'],
  ]);
});
it('carries each drawing as one path, unchanged from the file in docs/design/logos', () => {
  const d = (file: string) => /<path d="([^"]+)"/.exec(readFileSync(join(ROOT, 'docs/design/logos', file), 'utf8'))?.[1];
  expect(CLAUDE_INFO.logo.path).toBe(d('claude.svg'));
  expect(CODEX_INFO.logo.path).toBe(d('openai.svg'));
});
it('says what each tool\'s sessions have', () => {
  expect([CLAUDE_INFO.peerNames, CLAUDE_INFO.subagents]).toEqual([true, true]);
  expect([CODEX_INFO.peerNames, CODEX_INFO.subagents]).toEqual([false, false]);
});
it('finds a tool by its record source, and nothing for an unknown one', () => {
  expect(toolInfo('codex')).toBe(CODEX_INFO);
  expect(toolInfo('other')).toBeUndefined();
});
it('shortens a model id by its tool\'s rule and leaves every other id alone', () => {
  expect(cardModel('claude-code', 'claude-opus-4-5-20251101')).toBe('opus-4-5');
  expect(cardModel('codex', 'gpt-x-codex')).toBe('gpt-x-codex');
  expect(cardModel('other', 'claude-opus-4-5')).toBe('claude-opus-4-5');
});
```

Move the whole `describe('shortModel', …)` block of `format.test.ts` here, calling `CLAUDE_INFO.shortModel!` instead.

- [ ] **Step 2: Run** `npx vitest run test/unit/catalog.test.ts` — FAIL (modules missing).
- [ ] **Step 3: Implement** the four files. `shortModel` moves from `format.ts` to `claude/info.ts` with its doc comment; `card.ts` calls `cardModel(record.source, name)`.
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm test` — PASS.
- [ ] **Step 5: Commit** `feat(tools): add the tool catalog with each tool's logo and traits`.

---

### Task 2: `Tool`, `ToolSet`, and pruning by source

**Files:**
- Create: `src/tools/tool.ts`, `src/tools/toolSet.ts`
- Modify: `src/state/userState.ts:175-187` (`prune`)
- Test: `test/unit/toolSet.test.ts` (new), `test/unit/userState.test.ts`

**Interfaces:**
- Consumes: `ToolInfo` (Task 1), `SessionRecord`, `Disposable` (`src/sources/sessionSource.ts`), `Strings`.
- Produces:

```ts
// src/tools/tool.ts
import type * as vscode from 'vscode';
/** Whether this window can open a session; `reason` is a sentence for the user, already in their language. */
export type OpenCheck = { canOpen: true } | { canOpen: false; reason: string };
export interface ToolStatus {
  /** False once the tool's data folder was looked for and is not there; true before that. */
  homeFound: boolean;
  /** True once the first read finished, or there is no folder to read. */
  loaded: boolean;
}
export interface Tool {
  readonly info: ToolInfo;
  /** Reads its settings and starts reading; a second call replaces the first run. */
  start(): void;
  /** Reads now and looks for the data folder again. Never rejects. */
  refresh(): Promise<void>;
  /** Looks for the data folder again. Never rejects. */
  checkHome(): Promise<void>;
  getRecords(): SessionRecord[];
  status(): ToolStatus;
  /** Fires when the records, the status, or what this window can open changed. */
  onDidChange(listener: () => void): Disposable;
  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck;
  /** Marks the record seen, then opens it or tells the user why it cannot. Starts no process. Never rejects. */
  open(record: SessionRecord): Promise<void>;
  /** The × on a card. True when the tool handled it (a closed session it forgets). */
  dismiss(record: SessionRecord): boolean;
  /** Whether a settings change needs `start()` again; `affects` takes a full key such as 'agentRollcall.claudeHome'. */
  affectedBy(affects: (key: string) => boolean): boolean;
  dispose(): void;
}
/** What the extension gives every tool. */
export interface ToolHost {
  context: vscode.ExtensionContext;
  /** The extension's global storage folder; it exists. */
  storage: string;
  seenAt(recordId: string): number | undefined;
  dismissedAt(recordId: string): number | undefined;
  markSeen(recordId: string): void;
  /** `agentRollcall.<key>`. */
  setting<T>(key: string): T | undefined;
}
export interface ToolFactory {
  readonly info: ToolInfo;
  /** The tool is on unless `agentRollcall.<settingsKey>.enabled` is false. */
  readonly settingsKey: string;
  create(host: ToolHost): Tool;
}

// src/tools/toolSet.ts — pure
export class ToolSet {
  constructor(tools: readonly Tool[]);
  readonly tools: readonly Tool[];
  records(): SessionRecord[];                                   // the tools' records, in the tools' order
  find(recordId: string): { record: SessionRecord; tool: Tool } | undefined;
  toolOf(record: Pick<SessionRecord, 'source'>): Tool | undefined;
  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck; // no tool for the record: { canOpen: false, reason: '' }
  loaded(): boolean;      // no tools: true. Else: some tool has a record, or every tool's status().loaded
  homeFound(): boolean;   // some tool's status().homeFound
  names(): string[];      // info.name of each tool
  liveSources(): string[]; // info.id of each tool with a record whose state is not 'closed'
}

// src/state/userState.ts
/** Forgets every id not in `liveIds` whose source is one of `sources` (`<source>:…`), but only once more than 500 ids are stored. */
async prune(liveIds: string[], sources: string[]): Promise<void>;
```

- [ ] **Step 1: Write the failing tests.** `toolSet.test.ts` builds fake tools from a helper `fakeTool(id, records, status?)` and asserts:

```ts
it('lists the records of every tool in the tools\' order');
it('finds a record with the tool that owns it');
it('is loaded with no tools at all');
it('is loaded as soon as one tool has a record, though another is still reading');
it('is not loaded while no tool has a record and one has not finished its first read');
it('finds a home when any tool found one');
it('names as live sources only the tools with a session that runs', () => { /* a tool with only a closed record is not live */ });
it('keeps the other tools\' records when one tool\'s getRecords throws', () => {
  const set = new ToolSet([fakeTool('a', [rec('a:1')]), throwingTool('b')]);
  expect(set.records().map((r) => r.id)).toEqual(['a:1']);
  expect(set.loaded()).toBe(true);
});
it('refuses to open a record no tool owns', () => {
  expect(new ToolSet([]).checkCanOpen(rec('x:1'), strings)).toEqual({ canOpen: false, reason: '' });
});
```

In `userState.test.ts`, change the existing prune tests to pass the source of their ids and add:

```ts
it('forgets nothing of a source that is not named', async () => {
  // 501 stored ids: 300 'claude-code:…', 201 'codex:…'; prune([], ['claude-code'])
  // → every 'codex:…' id is still in order(); no 'claude-code:…' id is
});
```

- [ ] **Step 2: Run** `npx vitest run test/unit/toolSet.test.ts test/unit/userState.test.ts` — FAIL.
- [ ] **Step 3: Implement.** A throwing `getRecords()` or `status()` of one tool counts as "no records, loaded, no home" for that tool. Update the one caller of `prune` in `extension.ts` to pass `['claude-code']` for now (Task 3 replaces it).
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm test` — PASS.
- [ ] **Step 5: Commit** `feat(tools): add the tool interface and the set of enabled tools`.

---

### Task 3: Claude Code as a `Tool`; the extension stops naming it

**Files:**
- Move (git mv, logic unchanged): `src/view/openSession.ts` → `src/tools/claude/openSession.ts`; `src/view/tabSeen.ts` → `src/tools/claude/tabSeen.ts`; `src/state/closedSessions.ts` → `src/tools/claude/closedSessions.ts`; their tests keep their names and change imports only.
- Create: `src/tools/claude/claudeTool.ts`, `src/tools/index.ts`
- Modify: `src/extension.ts`, `src/view/viewModel.ts`, `src/view/strings.ts` (`open.extensionMissing`), `docs/design/claude-code-internals.md` and `CONTRIBUTING.md` (paths of moved files, the `src/tools/` row)
- Test: `test/unit/claudeTool.test.ts` (new), `test/unit/viewModel.test.ts`, `test/unit/openSession.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: `Tool`, `ToolHost`, `ToolFactory`, `OpenCheck`, `ToolSet` (Task 2); `CLAUDE_INFO` (Task 1).
- Produces:

```ts
// src/tools/claude/claudeTool.ts
export const CLAUDE_FACTORY: ToolFactory;   // info CLAUDE_INFO, settingsKey 'claudeCode'
// src/tools/index.ts
export const TOOL_FACTORIES: readonly ToolFactory[];   // [CLAUDE_FACTORY]
// src/view/viewModel.ts — ViewModelInputs loses workspaceFolders, officialInstalled, platform; gains:
check(record: SessionRecord): OpenCheck;
// src/tools/claude/openSession.ts — its own check keeps its reason keys under a new name:
export type ClaudeOpenCheck = { canOpen: true } | { canOpen: false; reason: 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };
```

What moves into `claudeTool.ts` from `extension.ts`, unchanged in behaviour: resolving the home (`claudeHome` setting, `CLAUDE_CONFIG_DIR`, home folder) and checking that it exists; creating `ClaudeCodeSource` with `cacheFile: join(storage, 'token-cache.json')`; `ClosedSessions` on workspace state key `closedSessions`, observed on every change of the records and refreshing the source on its own change; the tab-seen watcher on tab and tab-group events; `openRecord` with its location effects (settings section `claudeCode`, global state key `openClosedInTab`); firing `onDidChange` when the workspace folders or the installed extensions change. `checkCanOpen(record, strings)` turns `ClaudeOpenCheck` into `OpenCheck` with `strings['open.<reason>']`; `open.extensionMissing` becomes `'The {0} extension is not installed in this window.'` / `'{0} eklentisi bu pencerede kurulu değil.'`, filled with `info.name`. `dismiss` handles a record in state `closed` and returns true; anything else returns false. `affectedBy` is true for `agentRollcall.claudeHome`.

What stays in `extension.ts`: the store, the view provider, the status bar item, `redraw`, the view-mode commands, `reorder`, `handleMessage`, and one `ToolSet`. It creates every factory of `TOOL_FACTORIES` (the on/off setting comes in Task 4), calls `start()`, and on a tool's change prunes with `set.liveSources()` when a session runs, then redraws. `open` → `set.find(id)?.tool.open(record)`. `dismiss` → the tool first; if it returns false and the record is `unanswered`, `store.markDismissed`. `ready` → every tool's `checkHome()`. `agentRollcall.refresh` → every tool's `refresh()`. A store change redraws and refreshes every tool. A settings change calls `start()` on each tool it affects. `extension.ts` must not contain a product name, an extension id, a command id of another extension or a tab type after this task.

- [ ] **Step 1: Write the failing tests** in `test/unit/claudeTool.test.ts` (with `test/helpers/vscodeMock.ts` and `makeClaudeHome`, as `extension.test.ts` does):

```ts
it('reads the sessions of the Claude home and reports them loaded');
it('reports no home when the folder does not exist, and is loaded then');
it('starts again from another folder when the claudeHome setting changed', () => {
  expect(tool.affectedBy((key) => key === 'agentRollcall.claudeHome')).toBe(true);
  expect(tool.affectedBy((key) => key === 'agentRollcall.viewMode')).toBe(false);
});
it('says in the user\'s language why a terminal session cannot be opened', () => {
  expect(tool.checkCanOpen(cliRecord, getStrings('en'))).toEqual({ canOpen: false, reason: getStrings('en')['open.notVsCodeSession'] });
});
it('names the product when its extension is missing', () => {
  // reason === 'The Claude Code extension is not installed in this window.' and the Turkish sentence for 'tr'
});
it('shows a session remembered under the workspace key closedSessions as a closed card', async () => {
  // workspaceState preloaded with [{ sessionId, lastLiveAt }] as the previous version wrote it → one record in state 'closed'
});
it('forgets a closed session on dismiss and leaves any other record to the caller', () => {
  expect(tool.dismiss(closedRecord)).toBe(true);
  expect(tool.dismiss(workingRecord)).toBe(false);
});
it('marks a session seen when its tab becomes the active one');
```

`viewModel.test.ts`: replace the three removed inputs by a `check` stub and keep every existing expectation on `canOpen` / `cannotOpenReason`. `openSession.test.ts`: imports and the renamed type only. `extension.test.ts`: imports only; every existing test must pass as written.

- [ ] **Step 2: Run** `npx vitest run test/unit/claudeTool.test.ts` — FAIL (module missing).
- [ ] **Step 3: Move the three files** with `git mv` and fix imports; run `npm run typecheck`.
- [ ] **Step 4: Implement `claudeTool.ts` and `index.ts`, then rewrite `extension.ts` and `viewModel.ts`** as described above.
- [ ] **Step 5: Run** `npm run typecheck && npm run lint && npm test` — PASS, with `extension.test.ts` unchanged apart from imports.
- [ ] **Step 6: Update the paths** in `docs/design/claude-code-internals.md` and the folder table of `CONTRIBUTING.md` (add `src/tools/`: "One folder per tool: how its sessions are opened and seen in VS Code. `catalog.ts` and `index.ts` list the tools.").
- [ ] **Step 7: Commit** `refactor: put Claude Code behind the tool interface`.

---

### Task 4: The on/off setting and the empty states

**Files:**
- Modify: `package.json` (`contributes.configuration`), `package.nls.json`, `package.nls.tr.json`, `src/extension.ts`, `src/view/viewModel.ts`, `src/webview/protocol.ts`, `src/webview/render.ts`, `src/view/strings.ts`
- Test: `test/unit/extension.test.ts`, `test/unit/render.test.ts`, `test/unit/viewModel.test.ts`, `test/unit/manifest.test.ts`, `test/unit/strings.test.ts`, `test/helpers/vscodeMock.ts` if it needs a way to change a setting

**Interfaces:**
- Consumes: `TOOL_FACTORIES`, `ToolSet` (Tasks 2–3).
- Produces:
  - Setting `agentRollcall.claudeCode.enabled`: boolean, default `true`, description key `config.claudeCode.enabled.description` = "Show Claude Code sessions." / "Claude Code oturumlarını göster."
  - `ViewModel.lookedFor: string[]` — the names of the enabled tools (`set.names()`); `ViewModelInputs.lookedFor` likewise.
  - Strings: `empty.noHome` = `'{0} data was not found on this machine.'` / `'Bu makinede {0} verisi bulunamadı.'`; new `empty.noTools` = `'Every tool is switched off in the Agent Rollcall settings.'` / `'Agent Rollcall ayarlarında bütün araçlar kapalı.'`

Behaviour: `extension.ts` keeps one `Tool` per enabled factory. On activation and on every change of an `agentRollcall.<settingsKey>.enabled` setting it creates and starts the tools that are on and missing, disposes the ones that are off, rebuilds the `ToolSet` in factory order and redraws. No window reload. The empty line of the view, when there is no record: no tool enabled → `empty.noTools`; a home found → `empty.none`; else `empty.noHome` filled with the names joined by `new Intl.ListFormat(locale, { style: 'long', type: 'disjunction' })`.

- [ ] **Step 1: Write the failing tests.**

```ts
// render.test.ts
it('names the tool whose data was not found', () => {
  // homeFound false, lookedFor ['Claude Code'], en → 'Claude Code data was not found on this machine.'
});
it('joins several tools with "or" in the reader\'s language', () => {
  // lookedFor ['Claude Code', 'Codex'], en → 'Claude Code or Codex data was not found on this machine.'
  // tr → 'Bu makinede Claude Code veya Codex verisi bulunamadı.'
  // (the joining word is whatever Intl.ListFormat gives for the locale; assert the sentence it produces)
});
it('says that every tool is switched off', () => {
  // lookedFor [], records [] → strings['empty.noTools']
});
// extension.test.ts
it('shows no card and reads nothing while Claude Code is switched off', async () => { /* setting false before activate → model.records [], model.lookedFor [], status bar text for zero sessions */ });
it('brings the cards back in their remembered order when the tool is switched on again', async () => {
  // two sessions, order stored reversed; switch off → no records; switch on → the same reversed order
});
// manifest.test.ts
it('offers one on/off setting per tool, on by default', () => {
  expect(pkg.contributes.configuration.properties['agentRollcall.claudeCode.enabled']).toMatchObject({ type: 'boolean', default: true });
});
```

- [ ] **Step 2: Run** the four test files — FAIL.
- [ ] **Step 3: Implement** the setting, the model field, the strings and the tool lifecycle.
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm test` — PASS.
- [ ] **Step 5: Commit** `feat: add an on/off setting per tool and name the tools in the empty state`.

---

### Task 5: The logo, the "Tool" row and the per-tool display rules

**Files:**
- Create: `src/webview/toolLogo.ts`
- Modify: `src/webview/card.ts`, `src/webview/preview.ts`, `src/webview/idle.ts`, `src/webview/styles.css`, `src/view/strings.ts` (`field.tool` = "Tool" / "Araç")
- Test: `test/unit/render.test.ts`, `test/unit/preview.test.ts`

**Interfaces:**
- Consumes: `toolInfo`, `ToolInfo` (Task 1).
- Produces:

```ts
// src/webview/toolLogo.ts
/** The tool's logo: an <svg class="tool-logo" viewBox="0 0 24 24" role="img" aria-label=name> holding a <title> with the name and one <path d fill=colour>. */
export function toolLogo(info: ToolInfo): SVGSVGElement;
```

Rules:
- A card shows its tool's logo in the corner, before the age. The element is created on the card's first update and kept. An idle row shows it before its age. A record whose source is not in the catalog gets none.
- CSS: `.tool-logo` is 14 px square and does not shrink. In a high-contrast theme (`body.vscode-high-contrast`, `body.vscode-high-contrast-light`, and `@media (forced-colors: active)`) its path takes `fill: currentColor`. No colour value enters the stylesheet.
- The preview's key/value block gains a row "Tool" with `info.name`, directly after the state row; hidden when the source is not in the catalog.
- The preview's peer-name row and both copy controls are hidden when `info.peerNames` is false. With `peerNames` true, or an unknown source, the row behaves as today ("unknown" when the name is missing).
- `tokenFigure`: when `info.subagents` is false the figure is the main total, never partial. In the preview's token table the subagent column (heading and cells) is hidden then, and the "Subagents not counted yet" text is not shown.

- [ ] **Step 1: Write the failing tests.**

```ts
// render.test.ts
it('draws the tool\'s logo in its colour beside the age, named for assistive technology', () => {
  // record source 'claude-code' → card .corner svg.tool-logo: aria-label 'Claude Code', <title> 'Claude Code',
  // path fill '#D97757', and it precedes .age
});
it('draws a Codex card with the Codex logo', () => { /* source 'codex' → aria-label 'Codex', fill '#19C39C' */ });
it('keeps the same logo element across updates');
it('draws a card of an unknown tool without a logo', () => { /* source 'other' → no .tool-logo, no throw */ });
it('shows the logo on an idle row');
it('shows the whole token figure for a tool without subagents', () => {
  // source 'codex', tokens { main } and no subagents → text has no '+', and tokenFigure(...).partial === false
});
it('still marks a Claude Code figure as partial until its subagents are counted');
// preview.test.ts
it('names the tool in a row of its own', () => { /* 'Tool' / 'Claude Code'; Turkish label 'Araç' */ });
it('leaves the peer-name row and the copy controls out for a tool without peer names', () => { /* source 'codex' */ });
it('keeps "unknown" for a Claude Code session without a peer name');
it('hides the subagent column for a tool without subagents');
it('has no Tool row for an unknown tool');
```

- [ ] **Step 2: Run** `npx vitest run test/unit/render.test.ts test/unit/preview.test.ts` — FAIL.
- [ ] **Step 3: Implement** `toolLogo` with `document.createElementNS('http://www.w3.org/2000/svg', …)`, then the card, the idle row, the preview and the stylesheet.
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm test` — PASS (the stylesheet guard included).
- [ ] **Step 5: Commit** `feat(panel): show each card's tool as a coloured logo`.

---

### Task 6: The boundary guard and the documents

**Files:**
- Create: `test/unit/toolBoundary.test.ts`
- Modify: whatever the guard finds (comments in `src/model/sessionRecord.ts`, `src/sources/sessionSource.ts`, `src/webview/protocol.ts`, `src/view/viewModel.ts`, …), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`

**Interfaces:**
- Consumes: the finished tree of Tasks 1–5.

- [ ] **Step 1: Write the failing test.**

```ts
// Every file under src/ except the tools' own folders and the three lists.
const TOOL_OWNED = [/^src\/sources\/[^/]+\//, /^src\/tools\/[^/]+\//];
const LISTS = ['src/tools/catalog.ts', 'src/tools/index.ts', 'src/view/strings.ts'];
const NAMES = /claude|anthropic|codex|openai|chatgpt|copilot/i;
it('shared code names no tool', () => {
  expect(violations).toEqual([]);   // 'file:line: text' for every line of a shared file matching NAMES
});
it('checks at least the shared entry points', () => {
  expect(shared).toEqual(expect.arrayContaining(['src/extension.ts', 'src/webview/card.ts', 'src/model/deriveState.ts']));
});
```

- [ ] **Step 2: Run** `npx vitest run test/unit/toolBoundary.test.ts` — FAIL, listing the remaining mentions.
- [ ] **Step 3: Reword** each listed line so it describes the field or rule without a product ("the tool's own word for how the session was started", "`<source>:` plus the tool's session id"). No behaviour changes; a string constant that names a product moves into the tool's folder.
- [ ] **Step 4: Documents.**
  - `README.md`: in the settings section, the new setting; in "Trademarks", one sentence: the logos on the cards identify the tools, are drawn from Simple Icons (CC0) and belong to their owners.
  - `CHANGELOG.md`, under "Unreleased": the logo on every card and the "Tool" row in the preview; the `agentRollcall.claudeCode.enabled` setting.
  - `CONTRIBUTING.md`, "Rules the code keeps": shared code names no tool (`test/unit/toolBoundary.test.ts`); a new tool is a folder under `src/sources/` and `src/tools/` plus one line in each of the two lists.
- [ ] **Step 5: Run** `npm run typecheck && npm run lint && npm test` — PASS.
- [ ] **Step 6: Commit** `test: guard that shared code names no tool`.

---

## After the last task

- `npm run build && npm run package` produces `agent-rollcall-0.1.0.vsix` (git-ignored). Installing it is the owner's step.
- Owner's check (spec §9 step 1): their Claude Code panel looks and behaves as before, with the logo on each card, the "Tool" row in the preview and the new setting.
- Next: the spike on real Codex sessions (spec §9 step 2), then the Codex plan.
