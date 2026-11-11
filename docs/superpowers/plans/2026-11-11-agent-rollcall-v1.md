# Agent Rollcall v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A VS Code extension that shows every live Claude Code session on the machine as fixed-position cards in a bottom-Panel view, with state, last output, peer name, branch, model · effort, tokens and exact task progress.

**Architecture:** The extension host reads Claude Code's local files (session registry, transcripts, subagent files) through one `SessionSource` and turns them into `SessionRecord`s; a pure `deriveState` function decides each session's state. A webview view renders the records it is sent and posts user actions back; a small shared state file holds seen marks and card order. Nothing is written outside the extension's own storage and nothing leaves the machine.

**Tech Stack:** TypeScript (strict), VS Code extension API (`engines.vscode ^1.95.0`), esbuild (two bundles: host and webview), Vitest + happy-dom, ESLint + typescript-eslint, `@vscode/vsce`. No UI framework, no runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-11-11-agent-rollcall-design.md` — read it before any task. Section numbers below (§) refer to it.

## Global Constraints

- Read-only on Claude Code's files: never write under the Claude home; never open `.credentials.json` or `sessions/*.key` (§4).
- No network and no telemetry: `http`, `https`, `net`, `tls`, `dgram`, `fetch(`, `XMLHttpRequest`, `WebSocket` do not appear in `src/` (§4, §8).
- No `child_process` in `src/` and no `powershell` anywhere in the product (§4). (`scripts/` may spawn `node` only.)
- Never start a Claude process and never run `claude --resume` (§4).
- Transcript text is untrusted: in webview code only `textContent` / `createTextNode`; `innerHTML`, `outerHTML`, `insertAdjacentHTML` do not appear in `src/webview/` (§4, §8).
- Webview CSP: `default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}'; img-src ${cspSource};` — no remote resources (§8).
- Colours come only from `--vscode-*` variables: no hex, `rgb(`, `hsl(` or named colours in `src/webview/styles.css` (§5.7).
- No real data in the repository: fixtures, screenshots and docs use the invented project `webshop`, peer names `webshop-NN`, paths under `C:\work\webshop` (§4).
- Cards never move by themselves; unknown values are shown as unknown or left out, never guessed (§4).
- The extension never opens its view at startup, never steals focus, never moves the user's panels (§4).
- Undocumented formats: every parser treats a missing or wrong-typed field as unknown and never throws on a malformed line or file (§7).
- UI strings exist in English and Turkish (§5.13). Code, comments, docs and commits are English; commits follow Conventional Commits.
- Commit only inside this repository. Creating the GitHub repository, pushing, publishing and installing the extension into the owner's VS Code each need the owner's explicit confirmation (§11).
- Subagents used for this plan run on Opus-class models or better, never Sonnet or Haiku (owner's standing rule).
- A check that needs eyes on a running VS Code window is either observed or reported as "not done, for the owner" — never assumed to pass.

## Review Focus

Conditions the spec implies but states no test for; each is pinned to the task that owns the code.

1. **A transcript line is half-written when read.** The reader must keep the incomplete tail for the next read, not drop the entry and not throw. → Task 4.
2. **A transcript shrinks or is replaced** (rewrite, compaction). The reader must notice the smaller size and rebuild from offset 0 instead of reading garbage. → Task 4.
3. **A registry file outlives its process.** A dead pid is not listed; a `.key` file or a directory named like a registry file is never opened. → Task 3.
4. **First run with many idle sessions.** Installing the extension must not turn every existing idle session into *Your turn*; only turns that finish after first activation do. → Task 8.
5. **Hostile or huge output text** (HTML, script tags, a megabyte line, markdown in the status bar tooltip). It is shown as text, bounded in length, and cannot inject markup or command links. → Tasks 4, 9, 10 and 11.

---

## File Structure

```text
package.json  tsconfig.json  esbuild.mjs  eslint.config.mjs  vitest.config.ts
.gitignore  .gitattributes  .vscodeignore  LICENSE
src/
  extension.ts                    activate/deactivate: wires everything
  model/sessionRecord.ts          SessionRecord and friends (types only)
  model/deriveState.ts            pure state rules (§5.4)
  model/order.ts                  pure ordering helpers (§5.11)
  model/format.ts                 formatTokens, formatAge, clampText
  sources/sessionSource.ts        SessionSource interface (§6)
  sources/claude/paths.ts         resolve the Claude home
  sources/claude/registry.ts      sessions/<pid>.json
  sources/claude/transcript.ts    incremental JSONL reader
  sources/claude/taskList.ts      task-list progress
  sources/claude/subagents.ts     subagent files
  sources/claude/claudeSource.ts  watch + assemble records
  state/userState.ts              seen marks + order, shared file
  view/strings.ts                 UI strings, English + Turkish
  view/sessionsViewProvider.ts    WebviewViewProvider, messages, badge
  view/openSession.ts             jump to the official extension's tab
  view/tabSeen.ts                 mark seen when the user switches to a session tab
  view/statusBar.ts               status bar item + tooltip
  webview/protocol.ts             message types shared by host and webview
  webview/main.ts                 webview entry: messages in, DOM out
  webview/render.ts               cards, rows, idle strip, empty state
  webview/preview.ts              hover preview
  webview/reorder.ts              drag and keyboard reorder
  webview/styles.css
test/helpers/claudeHome.ts        builds a synthetic Claude home in a temp dir
test/unit/*.test.ts
scripts/demo-home.mjs             synthetic live home for screenshots
docs/design/claude-code-internals.md   what was verified about the formats
docs/design/mockups/              the two anonymised mockups
.github/                          workflows, issue and PR templates
README.md  CHANGELOG.md  CONTRIBUTING.md  SECURITY.md  CODE_OF_CONDUCT.md
media/icon.png
```

---

### Task 1: Scaffold, toolchain, guards and an empty Sessions view

**Files:**

- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `eslint.config.mjs`, `vitest.config.ts`, `.gitignore`, `.gitattributes` (`* text=auto eol=lf`), `.vscodeignore`, `LICENSE` (MIT, "Murat Emin SAYAN", 2026)
- Create: `src/extension.ts`, `src/view/sessionsViewProvider.ts`, `src/model/sessionRecord.ts`
- Create: `package.nls.json`, `package.nls.tr.json` (keys `view.title` = Sessions / Oturumlar, plus one per command title and setting description), `media/icon.svg` (single-colour glyph that uses `currentColor`)
- Create: `.github/workflows/ci.yml`
- Test: `test/unit/manifest.test.ts`, `test/unit/sourceGuards.test.ts`

**Interfaces:**

- Produces (`src/model/sessionRecord.ts`), used by every later task:

```ts
export type SessionState =
  | 'working' | 'waitingOnSubagents' | 'waitingOnBackground'
  | 'waitingForYou' | 'yourTurn' | 'idle';
export interface TokenTotals { input: number; output: number; cacheRead: number; cacheWrite: number }
export type TaskStatus = 'pending' | 'inProgress' | 'done';
export interface Progress { done: number; total: number; current?: string; items: { label: string; status: TaskStatus }[] }
export interface SessionRecord {
  id: string;                 // `${source}:${sessionId}`
  source: string;             // 'claude-code'
  sessionId: string;
  state: SessionState;
  stateDetail?: string;       // what it waits for, e.g. 'input needed · Bash: npm run test'
  endsWithQuestion: boolean;
  stateSince?: number;        // epoch ms
  startedAt?: number;
  title?: string;
  peerName?: string;
  cwd?: string;
  branch?: string;
  model?: string;
  effort?: string;
  tokens?: { main: TokenTotals; subagents: TokenTotals; contextSize?: number };
  lastOutput?: string;
  lastOutputAt?: number;
  activity?: string;          // e.g. 'Bash: npm run test'
  progress?: Progress;
  activeSubagents: number;
  entrypoint?: string;        // 'claude-vscode' | 'cli' | …
}
export const zeroTokens = (): TokenTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
```

- Manifest decisions: `name` `agent-rollcall`, `displayName` `Agent Rollcall`, `publisher` `mimemin`, `version` `0.1.0`, `license` `MIT`, `engines.vscode` `^1.95.0`, `main` `./dist/extension.js`, `activationEvents` `["onStartupFinished"]` (the status bar item must work while the view is closed), `extensionKind` `["ui"]`.
- `contributes.viewsContainers.panel`: `{ id: "agentRollcall", title: "%view.title%", icon: "media/icon.svg" }`; `contributes.views.agentRollcall`: `[{ type: "webview", id: "agentRollcall.sessions", name: "%view.title%" }]`.
- Commands: `agentRollcall.focus`, `agentRollcall.refresh`, `agentRollcall.setViewMode`.
- Settings: `agentRollcall.viewMode` (`auto` | `cards` | `rows`, default `auto`), `agentRollcall.claudeHome` (string, default empty = auto), `agentRollcall.previewDelayMs` (number, default `350`).
- npm scripts: `build`, `watch`, `lint`, `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `package` (`vsce package --no-dependencies`).
- Dependencies are dev-only: `typescript`, `esbuild`, `vitest`, `happy-dom`, `eslint`, `typescript-eslint`, `@types/node@22`, `@types/vscode@~1.95.0`, `@vscode/vsce`. Install the current stable of each and commit `package-lock.json`.

- [ ] **Step 1: Initialise the repository**

```bash
git init -b main
```

- [ ] **Step 2: Write the failing tests**

`test/unit/manifest.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';

describe('extension manifest', () => {
  it('puts the Sessions webview view in the bottom panel', () => {
    expect(pkg.contributes.viewsContainers.panel[0].id).toBe('agentRollcall');
    expect(pkg.contributes.views.agentRollcall[0]).toMatchObject({ type: 'webview', id: 'agentRollcall.sessions' });
  });
  it('activates after startup only and has no runtime dependencies', () => {
    expect(pkg.activationEvents).toEqual(['onStartupFinished']);
    expect((pkg as { dependencies?: object }).dependencies ?? {}).toEqual({});
  });
});
```

`test/unit/sourceGuards.test.ts` — walks `src/` and fails on a forbidden pattern:

```ts
const FORBIDDEN_EVERYWHERE = [
  /\bchild_process\b/, /\bpowershell\b/i, /from ['"]node:(https?|net|tls|dgram)['"]/, /from ['"](https?|net|tls|dgram)['"]/,
  /\bfetch\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\.credentials\.json/, /--resume\b/,
];
const FORBIDDEN_IN_WEBVIEW = [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\.write\b/];
const FORBIDDEN_IN_CSS = [/#[0-9a-fA-F]{3,8}\b/, /\brgba?\(/, /\bhsla?\(/];
// it('src has no network, process-spawning or credential access')
// it('webview code never builds HTML from strings')
// it('styles.css takes every colour from the theme')   — passes vacuously until the file exists
```

- [ ] **Step 3: Run the tests and see them fail**

Run: `npx vitest run` — Expected: FAIL (no `package.json` contributes yet / no `src`).

- [ ] **Step 4: Create the toolchain files and the minimal extension**

`src/extension.ts` exports `activate(context: vscode.ExtensionContext): void` and `deactivate(): void`; `activate` registers `SessionsViewProvider` for `agentRollcall.sessions` and the `agentRollcall.focus` command (executes `agentRollcall.sessions.focus`). `SessionsViewProvider.resolveWebviewView` sets `enableScripts: true`, `localResourceRoots: [dist]`, and HTML containing the CSP from Global Constraints and an empty `<main id="app">`. `esbuild.mjs` builds `src/extension.ts` → `dist/extension.js` (cjs, node22, external `vscode`) and `src/webview/main.ts` → `dist/webview.js` (iife, browser), and copies `src/webview/styles.css` → `dist/webview.css`. Create empty `src/webview/main.ts` and `src/webview/styles.css` so the build passes.

- [ ] **Step 5: Run every gate**

Run: `npm run lint && npm run typecheck && npm test && npm run build && npm run package`
Expected: all pass; `agent-rollcall-0.1.0.vsix` is produced.

- [ ] **Step 6: Add CI**

`.github/workflows/ci.yml`: on `push` and `pull_request`; `windows-latest` and `ubuntu-latest`; Node 22; `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run package`; upload the `.vsix` as an artifact.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: scaffold the extension, toolchain, source guards and CI"
```

---

### Task 2: Verify the undocumented formats and build the synthetic Claude home helper

This task produces knowledge and a test helper; it changes no product behaviour. Read §7 first. Everything read from the real `~/.claude` stays out of the repository: write down *shapes*, never contents.

**Files:**

- Create: `docs/design/claude-code-internals.md`
- Create: `test/helpers/claudeHome.ts`
- Test: `test/unit/claudeHome.helper.test.ts`

**Interfaces:**

- Produces:

```ts
export interface FakeSession {
  pid: number; sessionId: string; name?: string; cwd?: string;
  status?: 'busy' | 'idle' | 'waiting'; waitingFor?: string;
  kind?: string; entrypoint?: string; startedAt?: number; statusUpdatedAt?: number;
  transcript?: object[] | null;            // null = no transcript file
  subagents?: { id: string; finished: boolean; background: boolean; entries: object[] }[];
}
export async function makeClaudeHome(sessions: FakeSession[]): Promise<{ home: string; cleanup(): Promise<void> }>;
// entry factories — all return one JSONL entry shaped like the real ones
export function aiTitle(sessionId: string, title: string): object;
export function userPrompt(text: string, at: number): object;
export function toolResult(toolUseId: string, at: number): object;
export function assistantText(messageId: string, text: string, at: number, opts?: AssistantOpts): object;
export function assistantToolUse(messageId: string, toolUseId: string, tool: string, input: object, at: number, opts?: AssistantOpts): object;
export interface AssistantOpts { stopReason?: 'end_turn' | 'tool_use' | 'stop_sequence'; model?: string; effort?: string; branch?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number } }
```

`makeClaudeHome` writes `sessions/<pid>.json`, `projects/C--work-webshop/<sessionId>.jsonl`, and `projects/C--work-webshop/<sessionId>/subagents/agent-<id>.jsonl` + `agent-<id>.meta.json` (`{"finished": <bool>, "requestShape": "background" | "foreground"}`), under `os.tmpdir()`.

Already verified on 2026-11-11 (record these in the internals note as verified):

- one API response is written as several `assistant` entries, one per content block, sharing `message.id` and an identical `message.usage`; sums must count each `message.id` once;
- `message.stop_reason` is `end_turn` or `tool_use`; entry-level `effort`, `gitBranch`, `cwd`, `timestamp` (ISO string);
- a subagent's `agent-<id>.meta.json` carries `finished: true` when it is done and `requestShape: "background"` for background runs;
- registry fields as listed in §7.

- [ ] **Step 1: Capture the task-list shape**

In a new empty folder under the system temp directory, start a real Claude Code session by hand or with the `claude` CLI in print mode, asking it to "create a task list with three items using your task tool, then mark the first one completed". Open the transcript it wrote and record in `docs/design/claude-code-internals.md`, section "Task list": the tool name(s), the input shape of each, how an item's status changes, and whether results carry ids. If this Claude Code version has no task tool, write that down, and in Task 5 implement `readTaskProgress` to return `undefined` — then stop and tell the owner before continuing past Task 5.

- [ ] **Step 2: Read how the official extension opens a session**

Read (do not run) the newest `~/.vscode/extensions/anthropic.claude-code-*/package.json` and search its `extension.js` for `editor.open` and the URI handler path `/open`. Record in the internals note, section "Opening a session": the arguments `claude-vscode.editor.open` accepts, whether passing a session id focuses an already-open tab or opens a second one, the `viewType` of a session tab, and where the tab's title comes from.

- [ ] **Step 3: Write the helper's failing test**

```ts
it('writes a registry file, a transcript and subagent files in the real layout', async () => {
  const { home, cleanup } = await makeClaudeHome([{
    pid: 4242, sessionId: 's-1', name: 'webshop-01', cwd: 'C:\\work\\webshop', status: 'busy',
    transcript: [aiTitle('s-1', 'Order form validation'), assistantText('m1', 'Hello', 1_000)],
    subagents: [{ id: 'a1', finished: false, background: true, entries: [] }],
  }]);
  expect(JSON.parse(await readFile(join(home, 'sessions', '4242.json'), 'utf8'))).toMatchObject({ sessionId: 's-1', name: 'webshop-01', status: 'busy', kind: 'interactive' });
  expect((await readFile(join(home, 'projects', 'C--work-webshop', 's-1.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
  expect(JSON.parse(await readFile(join(home, 'projects', 'C--work-webshop', 's-1', 'subagents', 'agent-a1.meta.json'), 'utf8'))).toMatchObject({ finished: false, requestShape: 'background' });
  await cleanup();
});
```

- [ ] **Step 4: Run it and see it fail** — `npx vitest run test/unit/claudeHome.helper.test.ts` → FAIL (module not found).
- [ ] **Step 5: Implement `test/helpers/claudeHome.ts`** with the signatures above; defaults `kind: 'interactive'`, `entrypoint: 'claude-vscode'`.
- [ ] **Step 6: Run it and see it pass.**
- [ ] **Step 7: Commit**

```bash
git add docs/design/claude-code-internals.md test/
git commit -m "docs: record the verified Claude Code file formats; test: synthetic Claude home helper"
```

---

### Task 3: Session registry reader

**Files:**

- Create: `src/sources/claude/paths.ts`, `src/sources/claude/registry.ts`
- Test: `test/unit/registry.test.ts`

**Interfaces:**

- Produces:

```ts
// paths.ts
export function resolveClaudeHome(setting: string | undefined, env: NodeJS.ProcessEnv, homedir: string): string;
//   setting (non-empty) > env.CLAUDE_CONFIG_DIR > join(homedir, '.claude')
// registry.ts
export interface RegistryEntry {
  pid: number; sessionId: string; cwd?: string; name?: string;
  status?: 'busy' | 'idle' | 'waiting'; waitingFor?: string;
  startedAt?: number; statusUpdatedAt?: number; kind?: string; entrypoint?: string;
}
export function parseRegistryEntry(json: string): RegistryEntry | undefined;   // undefined unless pid:number and sessionId:string
export function isPidAlive(pid: number): boolean;                             // process.kill(pid, 0); EPERM counts as alive
export async function readRegistry(home: string, isAlive?: (pid: number) => boolean): Promise<RegistryEntry[]>;
//   only regular files matching /^\d+\.json$/ in <home>/sessions; kind === 'interactive'; alive pids only; missing dir → []
```

- [ ] **Step 1: Write the failing tests**

```ts
it('prefers the setting, then CLAUDE_CONFIG_DIR, then ~/.claude', () => {
  expect(resolveClaudeHome('D:\\x', { CLAUDE_CONFIG_DIR: 'E:\\y' }, 'C:\\Users\\dev')).toBe('D:\\x');
  expect(resolveClaudeHome('', { CLAUDE_CONFIG_DIR: 'E:\\y' }, 'C:\\Users\\dev')).toBe('E:\\y');
  expect(resolveClaudeHome(undefined, {}, 'C:\\Users\\dev')).toBe(join('C:\\Users\\dev', '.claude'));
});
it('keeps known fields and drops a status it does not know', () => {
  expect(parseRegistryEntry('{"pid":7,"sessionId":"s","status":"sleeping","name":"webshop-07"}'))
    .toEqual({ pid: 7, sessionId: 's', name: 'webshop-07' });
});
it('returns undefined for malformed JSON or missing ids', () => {
  expect(parseRegistryEntry('{')).toBeUndefined();
  expect(parseRegistryEntry('{"pid":"7","sessionId":"s"}')).toBeUndefined();
});
it('lists only live interactive sessions', async () => {
  // home with pids 1 (interactive), 2 (interactive, dead), 3 (kind "headless")
  expect((await readRegistry(home, (pid) => pid !== 2)).map((e) => e.pid)).toEqual([1]);
});
it('never opens key files or directories, and tolerates a missing folder', async () => {
  // sessions/1.abc.key containing "not json", a directory sessions/9.json/, and sessions/1.json
  expect((await readRegistry(home, () => true)).map((e) => e.pid)).toEqual([1]);
  expect(await readRegistry(join(home, 'nope'), () => true)).toEqual([]);
});
```

- [ ] **Step 2: Run and see them fail** — `npx vitest run test/unit/registry.test.ts`.
- [ ] **Step 3: Implement `paths.ts` and `registry.ts`** with the signatures above. A reused pid cannot be told apart without spawning a shell; accept it and say so in a comment and in the internals note.
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(claude): read the live session registry"`.

---

### Task 4: Incremental transcript reader

**Files:**

- Create: `src/sources/claude/transcript.ts`, `src/model/format.ts`
- Test: `test/unit/transcript.test.ts`, `test/unit/format.test.ts`

**Interfaces:**

- Produces:

```ts
// format.ts
export function clampText(text: string, max: number): string;   // keeps the END of the text; prefixes '…' when cut; strips C0 control chars except \n and \t
export function formatTokens(n: number, locale: string): string; // 950 → '950', 640_000 → '640K', 2_400_000 → '2.4M' ('2,4M' for tr)
export function formatAge(ms: number, locale: string): string;   // '12s' '3m' '2h' '4d'  (tr: '12 sn' '3 dk' '2 sa' '4 g')
// transcript.ts
export const MAX_LAST_TEXT = 4000;
export interface TranscriptSummary {
  title?: string; branch?: string; cwd?: string; model?: string; effort?: string;
  tokens: TokenTotals; contextSize?: number;
  lastText?: string; lastTextAt?: number; lastAssistantAt?: number; lastEntryAt?: number;
  activity?: string;
  turnEnded: boolean;
  pendingTool?: { id: string; name: string; label: string };
  taskCalls: { tool: string; input: unknown; at?: number }[];   // raw task-tool calls, interpreted in Task 5
}
export class TranscriptReader {
  constructor(path: string);
  refresh(): Promise<TranscriptSummary>;   // reads only bytes added since the last call
}
```

Rules the tests pin:

- `title` = the last `ai-title` entry's `aiTitle`.
- `model`, `effort`, `branch`, `cwd` = from the latest `assistant` entry that has them (`message.model`, `effort`, `gitBranch`, `cwd`).
- `tokens` sums `message.usage` once per `message.id`: `input_tokens`→`input`, `output_tokens`→`output`, `cache_read_input_tokens`→`cacheRead`, `cache_creation_input_tokens`→`cacheWrite`. `contextSize` = `input + cacheRead + cacheWrite` of the latest message.
- `lastText` = the latest `text` block of an `assistant` entry, clamped with `clampText(text, MAX_LAST_TEXT)`.
- `activity` = `"<tool>: <first string value of the input, one line, at most 80 chars>"` of the latest `tool_use` block, or just `"<tool>"`.
- `pendingTool` = the latest `tool_use` block whose `id` has not appeared as a `tool_result` `tool_use_id` in a later `user` entry.
- `turnEnded` = the latest `assistant` entry has `stop_reason` `end_turn` or `stop_sequence` and no `user` entry with real prompt content comes after it.
- `taskCalls` collects every `tool_use` whose tool name is listed in the internals note's "Task list" section.
- Timestamps are parsed from the entry's ISO `timestamp` into epoch ms.

- [ ] **Step 1: Write the failing tests** (build inputs with the Task 2 factories; write the file, call `refresh()`)

```ts
it('counts a response written as several entries once', async () => {
  // two entries with message id 'm1' and the same usage {input:10, output:5, cacheRead:100, cacheWrite:2}, one entry 'm2' {1,1,1,1}
  expect(s.tokens).toEqual({ input: 11, output: 6, cacheRead: 101, cacheWrite: 3 });
  expect(s.contextSize).toBe(3);
});
it('reports title, model, effort and branch from the latest entries', …);          // 'Order form validation', 'claude-x', 'high', 'feature/order-form'
it('keeps the last text block and names the current tool', …);                      // lastText 'Running the tests now.', activity 'Bash: npm run test'
it('marks the turn ended on end_turn and not ended after a new prompt', …);
it('reports the unanswered tool call as pending and clears it on its result', …);
it('reads only what was appended', async () => {
  // refresh(); append one assistantText; refresh() → lastText is the new text, tokens grew by that entry only
});
it('keeps a half-written last line for the next read', async () => {
  // append the first half of a JSON line (no newline); refresh() → summary unchanged, no throw
  // append the rest + '\n'; refresh() → the entry is counted exactly once
});
it('starts over when the file shrinks', async () => {
  // refresh() on 3 entries; overwrite the file with 1 different entry; refresh() → summary reflects only that entry
});
it('skips malformed lines and unknown entry types without throwing', …);
it('returns an empty summary for a missing file', …);                               // tokens all 0, turnEnded false
it('bounds a huge text block', …);                                                  // 1 MB text → lastText.length <= MAX_LAST_TEXT + 1
```

`format.test.ts`: the examples in the signatures above, for `en` and `tr`.

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.** Keep a byte offset and a carry buffer for the unterminated tail; if `stat.size < offset`, reset all accumulated state and read from 0. Read with a stream or positional reads, never the whole file after the first pass.
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(claude): incremental transcript reader"`.

---

### Task 5: Task-list progress and subagent tracking

**Files:**

- Create: `src/sources/claude/taskList.ts`, `src/sources/claude/subagents.ts`
- Test: `test/unit/taskList.test.ts`, `test/unit/subagents.test.ts`

**Interfaces:**

- Consumes: `TranscriptSummary.taskCalls`, `TranscriptReader` (Task 4); the "Task list" section of `docs/design/claude-code-internals.md` (Task 2).
- Produces:

```ts
// taskList.ts
export function readTaskProgress(calls: TranscriptSummary['taskCalls']): Progress | undefined;
//   undefined when there are no task calls or the shape is not the recorded one
// subagents.ts
export const SUBAGENT_STALE_MS = 30 * 60_000;
export interface SubagentInfo { active: number; total: number; blocking: boolean; tokens: TokenTotals; newestWriteAt?: number }
export class SubagentTracker {
  constructor(dir: string);                 // <project>/<sessionId>/subagents
  refresh(now: number): Promise<SubagentInfo>;
}
```

Rules:

- A subagent is **active** when its `meta.json` does not say `finished: true` **and** its `.jsonl` was modified within `SUBAGENT_STALE_MS` (a killed session leaves unfinished metas behind).
- `blocking` = at least one active subagent whose `requestShape` is not `"background"`.
- `tokens` = the sum of every subagent transcript's `tokens` (one `TranscriptReader` per file, kept between refreshes).
- `Progress.done` counts `done` items; `current` is the label of the first `inProgress` item, else undefined; items keep creation order.

- [ ] **Step 1: Write the failing tests**

```ts
// taskList — use the exact tool names and input shapes recorded in the internals note
it('reports 4 of 9 with the in-progress item as current', …);     // done 4, total 9, current 'Settings page'
it('follows status changes made by later calls', …);
it('returns undefined without task calls or for an unknown shape', …);
// subagents
it('counts unfinished, recently written subagents as active', async () => {
  // a1 finished, a2 unfinished background, a3 unfinished foreground
  expect(await tracker.refresh(now)).toMatchObject({ active: 2, total: 3, blocking: true });
});
it('ignores an unfinished subagent that has been silent for 30 minutes', …);        // utimes the file to now - SUBAGENT_STALE_MS - 1
it('sums subagent tokens and tolerates a missing folder', …);                       // missing dir → { active: 0, total: 0, blocking: false, tokens: zero }
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement both modules.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(claude): task-list progress and subagent tracking"`.

---

### Task 6: State derivation and ordering (pure)

**Files:**

- Create: `src/model/deriveState.ts`, `src/model/order.ts`
- Test: `test/unit/deriveState.test.ts`, `test/unit/order.test.ts`

**Interfaces:**

- Produces:

```ts
// deriveState.ts
export interface StateInputs {
  registryStatus?: 'busy' | 'idle' | 'waiting';
  turnEnded: boolean;
  activeSubagents: number;
  subagentsBlocking: boolean;
  lastAssistantAt?: number;
  seenAt?: number;               // effective seen mark (Task 8), undefined = never
}
export function deriveState(i: StateInputs): SessionState;
export function endsWithQuestion(text: string | undefined): boolean;   // last non-space char is '?' (also after closing quotes, brackets, '*', '_', '`')
// order.ts
export function sortRecords<T extends { id: string; startedAt?: number }>(records: T[], order: string[]): T[];
//   ids present in `order` first, in that order; the rest by startedAt ascending (unknown last), ties by id
export function moveId(order: string[], id: string, beforeId: string | undefined): string[];  // undefined = to the end
export function needsYou(state: SessionState): boolean;   // waitingForYou | yourTurn
export function isCard(state: SessionState): boolean;     // everything except 'idle'
```

`deriveState` decision table (first match wins):

| # | Condition | State |
| --- | --- | --- |
| 1 | `registryStatus === 'waiting'` | `waitingForYou` |
| 2 | `busy` and `activeSubagents > 0` and (`turnEnded` or `subagentsBlocking`) | `waitingOnSubagents` |
| 3 | `busy` and `turnEnded` | `waitingOnBackground` |
| 4 | `busy` | `working` |
| 5 | not busy and `activeSubagents > 0` | `waitingOnSubagents` |
| 6 | `lastAssistantAt` defined and (`seenAt` undefined or `lastAssistantAt > seenAt`) | `yourTurn` |
| 7 | otherwise (including unknown status) | `idle` |

- [ ] **Step 1: Write the failing tests** — one `it.each` row per table line, plus:

```ts
it('keeps a busy session that works beside its subagents as working', () => {
  expect(deriveState({ registryStatus: 'busy', turnEnded: false, activeSubagents: 2, subagentsBlocking: false })).toBe('working');
});
it('turns your-turn into idle once seen, and back when a newer message arrives', () => {
  const base = { registryStatus: 'idle' as const, turnEnded: true, activeSubagents: 0, subagentsBlocking: false };
  expect(deriveState({ ...base, lastAssistantAt: 100, seenAt: 100 })).toBe('idle');
  expect(deriveState({ ...base, lastAssistantAt: 101, seenAt: 100 })).toBe('yourTurn');
});
it('detects a closing question', () => {
  expect(endsWithQuestion('Shall I start?')).toBe(true);
  expect(endsWithQuestion('**Shall I start?**  ')).toBe(true);
  expect(endsWithQuestion('Done. See `a?b`.')).toBe(false);
  expect(endsWithQuestion(undefined)).toBe(false);
});
// order
it('keeps the remembered order and appends new sessions by start time', () => {
  expect(sortRecords([{ id: 'c', startedAt: 1 }, { id: 'a', startedAt: 3 }, { id: 'b', startedAt: 2 }], ['a']).map((r) => r.id)).toEqual(['a', 'c', 'b']);
});
it('moves an id before another, or to the end', () => {
  expect(moveId(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
  expect(moveId(['a', 'b', 'c'], 'a', undefined)).toEqual(['b', 'c', 'a']);
});
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(model): state derivation and card ordering"`.

---

### Task 7: The Claude Code source

**Files:**

- Create: `src/sources/sessionSource.ts`, `src/sources/claude/claudeSource.ts`
- Test: `test/unit/claudeSource.test.ts`

**Interfaces:**

- Consumes: Tasks 3–6.
- Produces:

```ts
// sessionSource.ts
export interface Disposable { dispose(): void }
export interface SessionSource {
  readonly id: string;
  start(): Promise<void>;
  refresh(): Promise<void>;
  getRecords(): SessionRecord[];
  onDidChange(listener: () => void): Disposable;
  dispose(): void;
}
// claudeSource.ts
export const POLL_MS = 2000;
export interface ClaudeSourceOptions {
  home: string;
  seenAt(recordId: string): number | undefined;
  isAlive?(pid: number): boolean;
  now?(): number;
  pollMs?: number;                // 0 disables the timer (tests call refresh())
}
export class ClaudeCodeSource implements SessionSource { constructor(options: ClaudeSourceOptions); readonly id: 'claude-code'; /* … */ }
```

Behaviour:

- `refresh()` reads the registry, finds each session's transcript by looking for `projects/*/<sessionId>.jsonl` (cache the path once found), refreshes its `TranscriptReader` and `SubagentTracker`, and builds a `SessionRecord` with `id = 'claude-code:<sessionId>'`.
- `state` from `deriveState`; `stateSince` = registry `statusUpdatedAt` (for `yourTurn`/`idle`: `lastAssistantAt` when later); `stateDetail` for `waitingForYou` = `waitingFor` joined with the pending tool's label by `' · '`; `endsWithQuestion` only meaningful for `yourTurn`.
- `title` falls back to the peer name, then to the session id's first 8 characters.
- Listeners fire only when the serialised records differ from the previous refresh.
- `start()` runs one refresh, then a `fs.watch` on `<home>/sessions` (errors ignored) plus a timer every `pollMs`. A refresh already in flight is not started twice.
- Readers and trackers of sessions that left the registry are dropped.

- [ ] **Step 1: Write the failing tests** — one synthetic home per case via `makeClaudeHome`, `pollMs: 0`, `isAlive: () => true`, fixed `now`:

```ts
it.each([
  ['working',              /* busy, last entry tool_use Bash */                                  'working'],
  ['background subagents', /* busy, end_turn, one unfinished background subagent */              'waitingOnSubagents'],
  ['blocked in a subagent',/* busy, pending Agent tool_use, one unfinished foreground subagent */ 'waitingOnSubagents'],
  ['background shell',     /* busy, end_turn, no subagents */                                    'waitingOnBackground'],
  ['permission dialog',    /* waiting, waitingFor "input needed", pending Bash */                'waitingForYou'],
  ['finished, unseen',     /* idle, end_turn at t=500, seenAt undefined */                       'yourTurn'],
  ['finished, seen',       /* idle, end_turn at t=500, seenAt 600 */                             'idle'],
])('%s', async (_name, expected) => { … expect(source.getRecords()[0].state).toBe(expected); });
it('fills the card fields', …);       // title, peerName 'webshop-01', branch, model, effort, tokens.main, lastOutput, activity, activeSubagents, progress
it('describes what a waiting session waits for', …);    // stateDetail 'input needed · Bash: npm run test'
it('lists a session without a transcript under its peer name', …);   // title 'webshop-08', tokens undefined, state from registry
it('returns nothing when the Claude home does not exist', …);
it('notifies only when something changed', …);          // two refreshes without changes → listener called once
it('drops a session whose process exited', …);          // isAlive flips to false → getRecords() is empty and the listener fires
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(claude): assemble session records from the registry, transcripts and subagents"`.

---

### Task 8: Seen marks and card order, shared across windows

**Files:**

- Create: `src/state/userState.ts`
- Test: `test/unit/userState.test.ts`

**Interfaces:**

- Consumes: `Disposable` from `src/sources/sessionSource.ts` (Task 7).
- Produces:

```ts
export interface UserState { version: 1; baselineAt: number; seen: Record<string, number>; order: string[] }
export class UserStateStore {
  constructor(file: string, now?: () => number);   // file = <globalStorage>/state.json
  load(): Promise<void>;                            // creates the file with baselineAt = now() on first run
  seenAt(recordId: string): number;                 // seen[recordId] ?? baselineAt
  markSeen(recordId: string, at: number): Promise<void>;
  order(): string[];
  setOrder(ids: string[]): Promise<void>;
  prune(liveIds: string[]): Promise<void>;          // forget ids that are gone, only when more than 500 are stored
  onDidChange(listener: () => void): Disposable;    // fires for own writes and for another window's
  dispose(): void;
}
```

Writes are atomic (temp file + rename in the same folder). Another window's write is picked up by `fs.watch` on the folder plus a re-read; an unreadable or corrupt file is treated as empty state with a fresh baseline, never an exception.

- [ ] **Step 1: Write the failing tests**

```ts
it('treats sessions that were idle before first run as seen', async () => {
  const store = new UserStateStore(file, () => 1_000); await store.load();
  expect(store.seenAt('claude-code:old')).toBe(1_000);       // Review Focus 4
});
it('remembers a seen mark and the order across instances', …);      // second store on the same file sees both
it('tells a second store about a change within two seconds', …);    // await a promise resolved by store2.onDidChange, with a 2 s timeout
it('recovers from a corrupt file', …);                              // file contains '{' → load() succeeds, new baseline
it('prunes only when more than 500 ids are stored', …);
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and see them pass.**
- [ ] **Step 5: Commit** — `git commit -m "feat(state): shared seen marks and card order"`.

---

### Task 9: Wire host and view; render cards, rows and the idle strip

**Files:**

- Create: `src/webview/protocol.ts`, `src/webview/render.ts`, `src/view/strings.ts`
- Modify: `src/webview/main.ts`, `src/webview/styles.css`, `src/view/sessionsViewProvider.ts`, `src/extension.ts`
- Test: `test/unit/render.test.ts` (happy-dom), `test/unit/strings.test.ts`

**Interfaces:**

- Consumes: `SessionSource`, `UserStateStore`, `sortRecords`, `isCard`, `needsYou`, `formatTokens`, `formatAge`, `clampText`.
- Produces:

```ts
// protocol.ts
export type ViewMode = 'auto' | 'cards' | 'rows';
export interface ViewRecord extends SessionRecord { canOpen: boolean; cannotOpenReason?: string }
export interface ViewModel { records: ViewRecord[]; viewMode: ViewMode; now: number; locale: string; strings: Strings; previewDelayMs: number }
export type HostMessage = { type: 'model'; model: ViewModel };
export type WebviewMessage =
  | { type: 'ready' } | { type: 'open'; id: string } | { type: 'markSeen'; id: string }
  | { type: 'copyName'; id: string } | { type: 'reorder'; ids: string[] } | { type: 'setViewMode'; mode: ViewMode };
// strings.ts
export type Strings = Record<StringKey, string>;
export function getStrings(locale: string): Strings;      // 'tr*' → Turkish, anything else → English
// render.ts
export const MAX_CARD_TEXT = 600;
export function renderApp(root: HTMLElement, model: ViewModel, post: (m: WebviewMessage) => void): void;
```

Pinned copy (`StringKey` → English / Turkish):

| Key | English | Turkish |
| --- | --- | --- |
| `view.title` | Sessions | Oturumlar |
| `state.working` | Working | Çalışıyor |
| `state.waitingOnSubagents` | Waiting on subagents | Alt ajan bekliyor |
| `state.waitingOnBackground` | Waiting on background work | Arka plan işi bekliyor |
| `state.waitingForYou` | Waiting for you | Sizi bekliyor |
| `state.yourTurn` | Your turn | Sıra sizde |
| `state.idle` | Idle | Boşta |
| `state.question` | question | soru |
| `subagents.count` | {0} subagents | {0} alt ajan |
| `idle.count` | {0} idle sessions | {0} boşta oturum |
| `action.open` | Go to session | Oturuma git |
| `action.copyName` | Copy name | Kimliği kopyala |
| `action.markSeen` | Mark as seen | Görüldü işaretle |
| `field.unknown` | unknown | bilinmiyor |
| `empty.none` | No live sessions. | Açık oturum yok. |
| `empty.noHome` | Claude Code data was not found on this machine. | Bu makinede Claude Code verisi bulunamadı. |
| `summary.needsYou` | {0} need you | {0} oturum sizi bekliyor |

(The remaining keys — field labels, view-mode names, open-failure reasons, status bar text — are added by the tasks that use them, always in both languages; `strings.test.ts` enforces it.)

Rendering rules:

- The host sorts with `sortRecords(records, store.order())` before sending; the webview draws records in the order it receives them. `isCard` records become cards; idle records go to one collapsed line `idle.count` that expands to plain rows (title, age).
- Card content and order as §5.2: chip (icon + text + age; `· question` when `state === 'yourTurn' && endsWithQuestion`; `· N subagents` on a `working` card with `activeSubagents > 0`; the count on a `waitingOnSubagents` card), title, progress line (`done/total`, bar, current) only when `progress` exists, last output (`clampText(…, MAX_CARD_TEXT)`; for `waitingForYou` lead with `stateDetail`; for `working` lead with `activity`), footer (peer name + copy control, branch, `model · effort`, tokens total = main + subagents, all four counters). Footer items with unknown values are left out.
- Every card is a `button`-like focusable element (`tabindex="0"`, `role="button"`, `aria-label` = state + title). Click or Enter posts `{ type: 'open', id }`.
- State is never colour alone: each chip has a codicon-free text label and a shaped marker.
- Layout by CSS container queries on the root: grid `repeat(auto-fill, minmax(230px, 1fr))`; at most 520px wide → one column, output clamped to two lines; at most 260px high in `auto` mode → rows. `cards` and `rows` modes force the layout.
- Colours: `--vscode-charts-orange` (waiting for you), `--vscode-charts-blue` (your turn), `--vscode-charts-green` (working), `--vscode-charts-purple` (both waiting-on states), `--vscode-descriptionForeground` (idle); surfaces from `--vscode-panel-background`, `--vscode-editorWidget-background`, `--vscode-panel-border`, `--vscode-foreground`, `--vscode-focusBorder`; font from `--vscode-font-family` and `--vscode-font-size`, meta text one step smaller.
- Host side: `extension.ts` creates `UserStateStore` (`context.globalStorageUri`), `ClaudeCodeSource` (`home` from `resolveClaudeHome(setting, process.env, os.homedir())`, `seenAt` from the store), starts it, and on any source or store change posts a new `model` to the view if it is resolved. `canOpen` is `false` with no reason until Task 10. `agentRollcall.refresh` calls `source.refresh()`. `retainContextWhenHidden` stays off; the view re-requests the model with `ready`.

- [ ] **Step 1: Write the failing tests**

```ts
it('has a Turkish text for every English one', () => {
  expect(Object.keys(getStrings('tr')).sort()).toEqual(Object.keys(getStrings('en')).sort());
  expect(getStrings('tr')['state.yourTurn']).toBe('Sıra sizde');
});
it('draws one card per non-idle session in the remembered order', …);     // 3 active + 2 idle → 3 [data-card], order = model order
it('collapses idle sessions into one counted line', …);                    // text '2 idle sessions'
it('shows state as text, with the question and subagent suffixes', …);     // 'Your turn · question', 'Working · 2 subagents'
it('shows progress only when it is known', …);                             // '4/9' present / absent
it('keeps model, effort and tokens on the card', …);                       // footer contains 'claude-x · high' and '2.4M'
it('leaves unknown footer fields out', …);
it('renders hostile output as text', () => {                                // Review Focus 5
  // lastOutput '<img src=x onerror=alert(1)><script>alert(2)</script>'
  expect(root.querySelector('img, script')).toBeNull();
  expect(root.textContent).toContain('<script>alert(2)</script>');
});
it('bounds very long output on the card', …);                              // 100_000 chars → output node text length <= MAX_CARD_TEXT + 1
it('posts open on click and on Enter', …);
it('shows the empty states', …);                                           // no records → 'No live sessions.'
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement** render, styles, strings, the provider's message handling (`ready`, `setViewMode` → writes the setting) and the wiring in `extension.ts`.
- [ ] **Step 4: Run every gate** — `npm run lint && npm run typecheck && npm test && npm run build`. The source guards from Task 1 now check real webview code and real CSS.
- [ ] **Step 5: See it run.** Start the Extension Development Host (F5, or `code --extensionDevelopmentPath=<repo>`), open the Sessions view in the Panel, confirm the live sessions of this machine appear and that switching the colour theme restyles the view without a reload. Do not save screenshots of real sessions. If you cannot see the window yourself, report this step as not done.
- [ ] **Step 6: Commit** — `git commit -m "feat(view): Sessions panel with cards, rows and the idle strip"`.

---

### Task 10: Interactions — jump, seen, copy, preview, reorder, view mode

**Files:**

- Create: `src/view/openSession.ts`, `src/view/tabSeen.ts`, `src/webview/preview.ts`, `src/webview/reorder.ts`
- Modify: `src/webview/main.ts`, `src/webview/render.ts`, `src/webview/styles.css`, `src/view/sessionsViewProvider.ts`, `src/view/strings.ts`, `src/extension.ts`
- Test: `test/unit/openSession.test.ts`, `test/unit/tabSeen.test.ts`, `test/unit/preview.test.ts`, `test/unit/reorder.test.ts`

**Interfaces:**

- Consumes: the "Opening a session" section of the internals note (Task 2); `moveId`; `WebviewMessage`.
- Produces:

```ts
// openSession.ts
export const OFFICIAL_EXTENSION_ID = 'anthropic.claude-code';
export type OpenCheck = { canOpen: true } | { canOpen: false; reason: 'notVsCodeSession' | 'otherWindow' | 'extensionMissing' };
export function checkCanOpen(record: Pick<SessionRecord, 'entrypoint' | 'cwd'>, workspaceFolders: string[], officialInstalled: boolean, platform: NodeJS.Platform): OpenCheck;
//   canOpen only when entrypoint === 'claude-vscode', the official extension is installed, and cwd equals or is inside a workspace folder
//   (path comparison case-insensitive on win32, separators normalised)
export async function openSession(sessionId: string, exec: (command: string, ...args: unknown[]) => Thenable<unknown>, openUri: (uri: string) => Thenable<boolean>): Promise<void>;
// tabSeen.ts
export function matchTabToRecord(tab: { label: string; viewType?: string }, records: Pick<SessionRecord, 'id' | 'title'>[]): string | undefined;
//   returns a record id only when the tab is an official-extension session tab (viewType per the internals note) and exactly one record has that title
// preview.ts
export function attachPreview(root: HTMLElement, getRecord: (id: string) => ViewRecord | undefined, model: () => ViewModel, post: (m: WebviewMessage) => void): void;
export const MAX_PREVIEW_TEXT = 4000;
// reorder.ts
export function attachReorder(root: HTMLElement, post: (m: WebviewMessage) => void): void;
```

Decisions:

- **Jump:** the primary route is `claude-vscode.editor.open` with the arguments the internals note records as *focusing an existing tab*; if the command throws, fall back to opening `vscode://anthropic.claude-code/open?session=<id>`. If the note says neither route can focus an open tab without resuming the session a second time, do not implement the jump: stop and bring it to the owner (§5.9).
- A record that cannot be opened keeps its card; clicking it shows the reason as a VS Code information message (strings `open.notVsCodeSession`, `open.otherWindow`, `open.extensionMissing`, both languages) and never spawns anything.
- **Seen:** `open` and `markSeen` messages call `store.markSeen(id, Date.now())`. `tabSeen.ts` listens to `window.tabGroups.onDidChangeTabs`; when the newly active tab matches exactly one record, mark it seen. A turn that finishes while its tab is already active is **not** marked seen (§5.12, owner decision): only a tab *change* marks.
- **Copy:** `copyName` writes the peer name to `vscode.env.clipboard`.
- **Preview** (§5.8): opens after `previewDelayMs` of hover, or on Space when a card has focus; closes on Escape, on leaving both card and preview, and when the model no longer has that record. It is positioned inside the root, beside the card where there is room, never outside the view. Content: title; key/value block (state + age, peer name + copy, branch and `cwd`, `model · effort`, tokens with input / output / cache read / cache write, main vs subagents, context size — unknown values read `field.unknown`); the task items when `progress` exists; `clampText(lastOutput, MAX_PREVIEW_TEXT)`; footer actions `action.open`, `action.copyName`, `action.markSeen`. `role="dialog"`, labelled by its title, focus moves into it when opened by keyboard and returns to the card on close.
- **Reorder:** cards are draggable; dropping posts `{ type: 'reorder', ids }` with the full new id order of the cards. With keyboard: Alt+ArrowLeft / Alt+ArrowRight on a focused card moves it one place. The host stores `setOrder(ids)`. Idle rows are not draggable.
- **View mode:** a small control in the view title bar (`view/title` menu contribution for `agentRollcall.setViewMode`, quick pick of Auto / Cards / Rows) writes `agentRollcall.viewMode`.

- [ ] **Step 1: Write the failing tests**

```ts
// openSession
it('allows only official-extension sessions of this window', () => {
  expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'c:\\work\\webshop\\api' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: true });
  expect(checkCanOpen({ entrypoint: 'cli', cwd: 'C:\\work\\webshop' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'notVsCodeSession' });
  expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\other' }, ['C:\\work\\webshop'], true, 'win32')).toEqual({ canOpen: false, reason: 'otherWindow' });
  expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: 'C:\\work\\webshop' }, ['C:\\work\\webshop'], false, 'win32')).toEqual({ canOpen: false, reason: 'extensionMissing' });
  expect(checkCanOpen({ entrypoint: 'claude-vscode', cwd: '/work/Webshop' }, ['/work/webshop'], true, 'linux')).toEqual({ canOpen: false, reason: 'otherWindow' });
});
it('falls back to the URI when the command fails, and never does both when it succeeds', …);
// tabSeen
it('matches a session tab by its exact, unique title', …);
it('does not match when two sessions share the title or the tab is not a session tab', …);
// preview (happy-dom, fake timers)
it('opens after the delay and closes on Escape', …);
it('shows unknown for missing values and the task items when known', …);
it('renders hostile output as text and bounds it', …);       // Review Focus 5
it('posts markSeen, copyName and open from its footer', …);
// reorder
it('posts the full new order after a drop', …);              // cards a,b,c; drop c before a → ids ['c','a','b']
it('moves a focused card with Alt+Arrow', …);
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run every gate.**
- [ ] **Step 5: Check on the real extension.** In the Extension Development Host with two real sessions open: *Go to session* focuses the existing tab and Task Manager shows no new `claude` process; switching to a *Your turn* session's tab clears it; a session read in the already-front tab stays *Your turn* until clicked. Write the result in the internals note.
- [ ] **Step 6: Commit** — `git commit -m "feat(view): jump to session, seen marks, hover preview, reorder and view modes"`.

---

### Task 11: Status bar item and view badge

**Files:**

- Create: `src/view/statusBar.ts`
- Modify: `src/view/sessionsViewProvider.ts`, `src/view/strings.ts`, `src/extension.ts`
- Test: `test/unit/statusBar.test.ts`

**Interfaces:**

- Produces:

```ts
export interface StatusModel { text: string; count: number; lines: { state: string; title: string; excerpt: string }[] }
export function buildStatus(records: SessionRecord[], strings: Strings): StatusModel;
//   count = records where needsYou(state); text = `${strings['view.title']} ${count}`; lines for those records, waitingForYou first,
//   title clamped to 60 chars, excerpt = the last 80 chars of lastOutput on one line
export function toTooltip(model: StatusModel, strings: Strings, md: { appendText(t: string): void; appendMarkdown(t: string): void }): void;
//   every state, title and excerpt goes through appendText; the only markdown is the line breaks and the final command link
```

Wiring: a right-aligned `StatusBarItem` (priority 100), `command: 'agentRollcall.focus'`, tooltip a `MarkdownString` with `isTrusted = { enabledCommands: ['agentRollcall.focus'] }` and `supportThemeIcons = false`; with `count === 0` the text is just the view title and there is no warning background. The webview view's `badge` is `{ value: count, tooltip: summary.needsYou }` and is cleared (`undefined`) at 0.

- [ ] **Step 1: Write the failing tests**

```ts
it('counts sessions that need the user and lists them, waiting first', …);          // text 'Sessions 3'
it('is quiet when nobody needs the user', …);                                       // text 'Sessions', lines []
it('passes transcript text as plain text only', () => {                             // Review Focus 5
  // title '[x](command:workbench.action.terminal.new)', excerpt '<b>**bold**</b>'
  const calls = { text: [] as string[], markdown: [] as string[] };
  toTooltip(model, strings, { appendText: (t) => calls.text.push(t), appendMarkdown: (t) => calls.markdown.push(t) });
  expect(calls.markdown.join('')).not.toContain('workbench.action.terminal.new');
  expect(calls.markdown.join('')).not.toContain('<b>');
  expect(calls.text.join('')).toContain('[x](command:workbench.action.terminal.new)');
});
```

- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement and wire.**
- [ ] **Step 4: Run every gate; check in the Extension Development Host** that the item updates while the Sessions view is closed and that its hover opens above the window.
- [ ] **Step 5: Commit** — `git commit -m "feat(view): status bar item and view badge for sessions that need the user"`.

---

### Task 12: Repository quality

**Files:**

- Create: `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1, contact via GitHub private vulnerability reporting / issues — no personal e-mail address), `.github/ISSUE_TEMPLATE/bug_report.yml`, `.github/ISSUE_TEMPLATE/feature_request.yml`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/workflows/release.yml`, `media/icon.png` (128 × 128), `scripts/demo-home.mjs`
- Create: `docs/design/mockups/panel-cards-v2.html`, `docs/design/mockups/panel-preview-v3.html` (copied from the mockup folder the controller names in the dispatch)
- Modify: `package.json` (`icon`, `description`, `categories: ["Other"]`, `keywords`, `repository`, `bugs`, `homepage`, `galleryBanner`), `.vscodeignore`
- Test: `test/unit/repoHygiene.test.ts`

**Interfaces:**

- Consumes: `makeClaudeHome` shapes (the demo script writes the same layout).
- Produces: `node scripts/demo-home.mjs <dir>` — writes a synthetic Claude home with six `webshop` sessions covering every state, keeps one idle `node` child process alive per session so their pids are live, prints the folder, and removes everything on Ctrl+C. Point `agentRollcall.claudeHome` at it to take screenshots.

README sections, in order: name + one-line pitch; hero screenshot (`docs/images/hero.png`, taken in the Extension Development Host against the demo home); "What it shows" (the five states table, card fields); "Install" (download the `.vsix` from Releases, *Extensions: Install from VSIX…*); "Use" (open the Sessions view, the status bar item, reorder, view modes, preview); "Progress" (the task-list tip from §5.6); "Privacy" (reads local files only, no network, no telemetry, writes only its own state file); "Compatibility" (Claude Code versions tested, Windows tested, macOS/Linux untested); "How it works and its limits" (undocumented files, may need an update after a Claude Code release, link to `docs/design/claude-code-internals.md`); "Roadmap" (other agent tools as new sources); "Contributing"; "License". Badges only for CI, latest release and licence.

`release.yml`: on tag `v*.*.*`; runs the gates, packages, creates a GitHub release with the `.vsix` attached and the matching `CHANGELOG.md` section as notes.

- [ ] **Step 1: Write the failing test**

```ts
it('ships the files a public project is expected to have', () => {
  for (const f of ['README.md', 'CHANGELOG.md', 'LICENSE', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
    '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/workflows/ci.yml', '.github/workflows/release.yml', 'media/icon.png'])
    expect(existsSync(f), f).toBe(true);
});
it('localises every manifest string', …);            // every %key% in package.json exists in package.nls.json and package.nls.tr.json
it('keeps real-looking data out of tracked text files', () => {
  // every tracked .md .html .json .ts .mjs .yml: no 'C:\\Users\\' path other than 'C:\\Users\\dev', no '/Users/' or '/home/' other than 'dev',
  // and no e-mail address
});
it('documents the privacy promise and the limits', …); // README contains the "Privacy" and "limits" headings and the words 'no telemetry'
```

- [ ] **Step 2: Run and see it fail.**
- [ ] **Step 3: Write the files.** Re-read both mockups before copying and confirm they hold only `webshop` data. Take the hero screenshot against the demo home only.
- [ ] **Step 4: Run every gate, then `npm run package`** and confirm the `.vsix` contains `dist/`, `media/`, `package.nls*.json`, `README.md`, `CHANGELOG.md`, `LICENSE` and nothing from `test/`, `docs/`, `scripts/` or `src/`.
- [ ] **Step 5: Commit** — `git commit -m "docs: README, community files, release workflow, icon and design mockups"`.

---

### Task 13: Acceptance with the owner

**Files:**

- Modify: `CHANGELOG.md` (0.1.0 entry), `docs/design/claude-code-internals.md` (acceptance notes)

No new code unless a check fails; a failing check becomes a regression test in the owning task's test file plus the fix.

- [ ] **Step 1: Ask the owner before installing.** Installing `agent-rollcall-0.1.0.vsix` into the owner's VS Code needs their go-ahead.
- [ ] **Step 2: Walk the eight checks of §10 with the owner on real sessions** and note each result: states within a few seconds; cards never move and a dragged order survives a restart; subagent waiting with a count; *Your turn* → *Working* after a reply; *Go to session* opens the right tab with no new process; light, dark and high-contrast themes; the three sizes against the mockups; everything works with the network disconnected.
- [ ] **Step 3: Record what the owner wants tuned** (which sessions stay as cards, text size on the card) as issues-to-be in the changelog's "Unreleased" section; do not widen the scope here.
- [ ] **Step 4: Commit** — `git commit -m "docs: record the 0.1.0 acceptance run"`.
- [ ] **Step 5: Publish only on the owner's word.** Ask the owner to confirm, then: create the public repository `mimemin/agent-rollcall` with a description and topics (`vscode-extension`, `claude-code`, `ai-agents`, `developer-tools`), push `main`, tag `v0.1.0` and let the release workflow attach the `.vsix`. Tell the owner the one-line `CLAUDE.md` rule from §5.6 is theirs to add.
