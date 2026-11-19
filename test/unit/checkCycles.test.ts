// The circular import check runs against invented source folders, and once against this repository's own.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';

const SCRIPT = join(__dirname, '..', '..', 'scripts', 'check-cycles.mjs');
const run = promisify(execFile);

/** A folder holding `files` (path to text); removed when the test ends. */
async function sources(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rollcall-cycles-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

/** Runs the script on `root`; the exit code is 0 unless it set another. */
async function check(root?: string): Promise<{ code: number; out: string }> {
  try {
    const { stdout } = await run(process.execPath, [SCRIPT, ...(root === undefined ? [] : [root])], { timeout: 60_000 });
    return { code: 0, out: stdout };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string };
    return { code: failed.code ?? 1, out: failed.stdout ?? '' };
  }
}

describe('scripts/check-cycles.mjs', () => {
  it('passes a tree without cycles, counting what it read', async () => {
    const root = await sources({
      'a.ts': "import { b } from './b';\nexport const a = b;\n",
      'b.ts': "import { c } from './sub/c';\nexport const b = c;\n",
      'sub/c.ts': "export const c = 1;\n",
      'sub/index.ts': "export { c } from './c';\n",
      'd.ts': "import { c } from './sub';\nimport * as fs from 'node:fs';\nexport const d = [c, fs];\n",
    });
    const { code, out } = await check(root);
    expect(code).toBe(0);
    expect(out).toContain('5 files, 4 imports between them');
    expect(out).toContain('no circular imports');
  });

  it('fails on a cycle and names its files in order, through a re-export and an index file', async () => {
    const root = await sources({
      'a.ts': "import { b } from './b';\nexport const a = 1;\nexport const ab = b;\n",
      'b.ts': "export { c as b } from './sub';\n",
      'sub/index.ts': "export { c } from './c';\n",
      'sub/c.ts': "import { a } from '../a';\nexport const c = a;\n",
    });
    const { code, out } = await check(root);
    expect(code).toBe(1);
    expect(out).toContain('a.ts -> b.ts -> sub/index.ts -> sub/c.ts -> a.ts');
  });

  it('leaves out imports that are types only, which are gone at run time', async () => {
    const root = await sources({
      'a.ts': "import type { B } from './b';\nimport { type B2 } from './b';\nexport const a = 1;\nexport type A = B | B2;\n",
      'b.ts': "import { a } from './a';\nexport type B = typeof a;\nexport type B2 = number;\nexport type { A } from './a';\n",
    });
    const { code, out } = await check(root);
    expect(code).toBe(0);
    expect(out).toContain('2 files, 1 import between them');
  });

  it('counts an import that also brings a value, and a side-effect import', async () => {
    const root = await sources({
      'a.ts': "import { type B, b } from './b';\nexport const a: B = b;\n",
      'b.ts': "import './a';\nexport type B = number;\nexport const b = 1;\n",
    });
    const { code, out } = await check(root);
    expect(code).toBe(1);
    expect(out).toContain('a.ts -> b.ts -> a.ts');
  });

  it('finds no cycle in this repository\'s own source', async () => {
    const { code, out } = await check();
    expect(out).toContain('no circular imports');
    expect(code).toBe(0);
  }, 60_000);
});
