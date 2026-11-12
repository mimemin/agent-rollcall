// Guards the line between shared code and the tools: only a tool's own folders and the three lists may name a tool.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../../src/tools/catalog';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(ROOT, 'src');

// A sub-folder of `src/sources/` or `src/tools/` belongs to one tool; files directly in those folders are shared.
const TOOL_OWNED = [/^src\/sources\/[^/]+\//, /^src\/tools\/[^/]+\//];
// The places that list every tool by name.
const LISTS = ['src/tools/catalog.ts', 'src/tools/index.ts', 'src/view/strings.ts'];
const NAMES = /claude|anthropic|codex|openai|chatgpt|copilot/i;

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

const shortName = (file: string): string => relative(ROOT, file).split(sep).join('/');

/** Every file under src/ except the tools' own folders and the three lists, as a path relative to the root. */
const shared = filesUnder(SRC)
  .map(shortName)
  .filter((file) => !TOOL_OWNED.some((pattern) => pattern.test(file)) && !LISTS.includes(file));

/** Every line of a shared file that names a tool, comments included, as `file:line: text`. */
const violations = shared.flatMap((file) =>
  readFileSync(join(ROOT, file), 'utf8')
    .split('\n')
    .flatMap((line, index) => (NAMES.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [])),
);

describe('tool boundary', () => {
  it('shared code names no tool', () => {
    expect(violations).toEqual([]);
  });

  it('guards the id and the name of every tool in the catalog', () => {
    // A tool added to the catalog without extending NAMES would slip through the guard above.
    expect(TOOLS.flatMap((tool) => [tool.id, tool.name]).filter((text) => !NAMES.test(text))).toEqual([]);
  });

  it('checks at least the shared entry points', () => {
    expect(shared).toEqual(
      expect.arrayContaining(['src/extension.ts', 'src/webview/card.ts', 'src/model/deriveState.ts']),
    );
  });
});
