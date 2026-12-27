# Contributing to Agent Rollcall

Thank you for taking the time. Bug reports, ideas and pull requests are all welcome. For anything larger than a
small fix, please open an issue first so we can agree on the approach before you spend time on it.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go through
[SECURITY.md](SECURITY.md), not public issues.

## Setting up

You need Node.js 22 and VS Code 1.95 or later. Windows is the platform the project is developed and tested on; macOS
and Linux should work, and reports from them are especially welcome.

```sh
npm ci
npm run build
```

| Command | What it does |
| --- | --- |
| `npm run build` | Bundles the extension and the webview into `dist/` with esbuild. |
| `npm run watch` | The same, rebuilding on every change. |
| `npm run lint` | ESLint. |
| `npm run typecheck` | TypeScript, no output. |
| `npm test` | The Vitest suite. |
| `npm run package` | Bundles again and builds `agent-rollcall-<version>.vsix` with `vsce`. |
| `npm run check:cycles` | Fails on a circular import in `src/`: a module that, through its imports, imports itself. Imports of types only do not count. |
| `npm run check:formats` | Reads every Claude Code, Codex and GitHub Copilot file on this machine and reports the shapes this build does not know (see below). |

CI runs `lint`, `typecheck`, `check:cycles`, `test`, `build` and `package` on Windows and Ubuntu for every push and pull request.
Please run them locally before you open a pull request.

## Trying it without your own sessions

`scripts/demo-home.mjs` writes a synthetic Claude Code folder with six invented `webshop` sessions, one in each state,
and keeps a do-nothing Node process alive for each so the panel treats them as live:

```sh
node scripts/demo-home.mjs
```

It prints the folder it made and the exact line to add to your settings, for example
`"agentRollcall.claudeHome": "<the folder it printed>"`. Then start VS Code with the extension loaded from your
checkout:

```sh
npm run build
code --extensionDevelopmentPath="$PWD"
```

In that window, add the setting and open the **Sessions** view. Stop the script with Ctrl+C (or `q` and Enter); it
stops its processes and removes the folder. It refuses to write into a folder that is not empty or that looks like a
real Claude Code folder. Press Enter in the script's terminal to give the "Your turn" session a new last message.

Use the demo folder, never your own sessions, for screenshots: `docs/images/hero.png` should be a capture of the
Sessions view at about 820 × 480 against this demo.

## After a tool update

The files Claude Code, Codex and GitHub Copilot write are undocumented, and each update can move them. The panel reports a shape a
reader did not know only for its live sessions; `npm run check:formats` reads every file under `~/.claude` and
`~/.codex` (or `--claude <dir> --codex <dir>`) through the same readers and prints, per tool, the versions seen, the
entry types the readers skip, the values of the enum-like fields and the kinds of shape not known. It exits with 1
when a shape a state depends on was not found as expected, and 0 otherwise; a new entry type by itself is listed,
not failed. It prints counts and names only, never a message, a title, a command or a path below the home. Run it
after an update of either tool, and when it fails, read the kind up in `docs/design/<tool>-internals.md`, look at
what the tool writes now, and update the reader, the note and the tests together.

## How the code is laid out

| Folder | What lives there |
| --- | --- |
| `src/model/` | The session record, state derivation, card order and formatting. Pure logic. |
| `src/sources/claude/` | Reading Claude Code's registry, transcripts and subagent files into session records. |
| `src/state/` | Seen marks and card order, stored in the extension's own storage. |
| `src/tools/` | One folder per tool: how its sessions are opened and seen in VS Code. `catalog.ts` and `index.ts` list the tools. |
| `src/view/` | The webview view provider, the status bar item, UI strings. |
| `src/webview/` | The code that runs inside the panel's webview. |
| `test/` | Unit tests and the synthetic Claude Code folder helper (`test/helpers/claudeHome.ts`). |
| `docs/design/` | What was observed about Claude Code's files, and the early layout mockups. |

The formats Agent Rollcall depends on are undocumented. Before changing a reader, read
[docs/design/claude-code-internals.md](docs/design/claude-code-internals.md), and update it when you observe something
new. Note the Claude Code version you observed it in, and say what is verified and what is inferred.

## Rules the code keeps

Some of these are enforced by tests (`test/unit/sourceGuards.test.ts`, `test/unit/repoHygiene.test.ts`,
`test/unit/toolBoundary.test.ts`); please keep them all.

- **No real data.** Tests, fixtures, screenshots, docs and examples use the invented project `webshop`: peer names
  such as `webshop-01`, paths under `C:\work\webshop`, invented titles and messages. Never paste a real transcript,
  session title, user name, local path or e-mail address, not even in an issue.
- **Read only.** Nothing writes under the Claude Code folder. The credentials file and the registry's `.key` files
  are never opened.
- **No network, no processes.** Code under `src/` makes no network request and imports no `child_process`.
- **Transcript text is untrusted.** The webview inserts it as text only, never as HTML.
- **Theme colours only.** The webview stylesheet takes every colour from `--vscode-*` variables. The tool logos'
  colours live in TypeScript, in each tool's `src/tools/<tool>/info.ts`.
- **Shared code names no tool.** Only a tool's own folders under `src/sources/` and `src/tools/`, and the lists
  `src/tools/catalog.ts`, `src/tools/index.ts` and `src/view/strings.ts`, name a product, comments included
  (`test/unit/toolBoundary.test.ts`). A new tool is:
  - a folder under `src/sources/` and one under `src/tools/`;
  - one line in each of the two lists, `src/tools/catalog.ts` and `src/tools/index.ts`;
  - its strings in both languages in `src/view/strings.ts`;
  - its on/off setting `agentRollcall.<settingsKey>.enabled` in `package.json`, with its description in both
    `package.nls.json` and `package.nls.tr.json`;
  - its name in the boundary guard's list, `NAMES` in `test/unit/toolBoundary.test.ts`.
- **Exact or nothing.** A field that is not known is shown as unknown or left out, never estimated.
- **Cards do not move by themselves.** Order changes only when the user reorders.
- **Both languages.** Every UI string exists in English and Turkish (`src/view/strings.ts`), and every `%key%` in
  `package.json` exists in both `package.nls.json` and `package.nls.tr.json`.
- **Tests.** A new behaviour comes with a test; a bug fix comes with a test that failed before it.

## Commits and pull requests

- Code, comments, docs and commit messages are in English.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), for example
  `fix(claude): keep the loading marker until a full read` or `docs: explain the seen marks`.
- Keep a pull request to one topic, and fill in the checklist in its description.
- Add a line to the `Unreleased` section of [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.

## Other files

- `media/icon.png` (the extension icon) is drawn by `node scripts/make-icon.mjs`. `media/icon.svg` is the same
  roll-call glyph in one colour, for the panel, and `media/agent-rollcall.ttf` holds it once more as a font glyph for
  the status bar, written by `node scripts/make-icon-font.mjs`. Change the three together.
- `docs/design/mockups/` holds the early layout references; see the README there.
- `README.tr.md` is the Turkish copy of `README.md`, and the one document not in English. Change the two together.

## Releasing

Maintainers only.

1. Move the `Unreleased` entries of `CHANGELOG.md` into a new `## [x.y.z] - YYYY-MM-DD` section and add its link at
   the bottom.
2. Set `"version": "x.y.z"` in `package.json` (and `package-lock.json`, for example with
   `npm version x.y.z --no-git-tag-version`), and commit.
3. Tag the commit `vx.y.z` and push the tag.

The [release workflow](.github/workflows/release.yml) then runs the CI gates, checks that the tag matches
`package.json`, packages the extension and creates a GitHub release with the `.vsix` attached and that version's
changelog section as its notes. It publishes nothing to any marketplace.
