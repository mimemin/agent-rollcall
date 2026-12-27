// Checks that the repository carries what a public project is expected to carry, and nothing it must not.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const at = (path: string): string => join(ROOT, path);
const read = (path: string): string => readFileSync(at(path), 'utf8');

/** Binary by git's rule of thumb: a NUL byte in the first 8000 bytes. Every other tracked file is scanned as text. */
const isBinary = (bytes: Buffer): boolean => bytes.subarray(0, 8000).includes(0);
/** The tests that read every tracked file get this long: a slow CI runner or a loaded machine takes more than the default. */
const TREE_WALK_TIMEOUT_MS = 30_000;
/** Never scanned by the tree walk: generated, installed or local working files. */
const NOT_SOURCE = new Set(['.git', 'node_modules', 'dist', '.superpowers']);

/** Every tracked file, as a path relative to the root with forward slashes. Falls back to walking the tree without git. */
function trackedFiles(): string[] {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const files = out.split('\0').filter((f) => f !== '');
    if (files.length > 0) return files.filter((f) => existsSync(at(f)));
  } catch {
    // no git, or not a checkout: walk the tree
  }
  return walk(ROOT);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (NOT_SOURCE.has(entry.name) || entry.name.endsWith('.vsix')) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [relative(ROOT, path).split(sep).join('/')];
  });
}

let trackedTextCache: { path: string; text: string }[] | undefined;

/** Every tracked text file with its content: read once, on first use, and shared by the tests that scan them all. */
function trackedText(): { path: string; text: string }[] {
  trackedTextCache ??= trackedFiles().flatMap((path) => {
    const bytes = readFileSync(at(path));
    return isBinary(bytes) ? [] : [{ path, text: bytes.toString('utf8') }];
  });
  return trackedTextCache;
}

// A user folder: `C:\Users\<name>` (also with doubled backslashes as in source strings), `/Users/<name>`, `/home/<name>`.
// Only the invented user `dev` may appear; a bare `C:\Users\` with no name after it is not a path to anyone.
const USER_FOLDER = /(?:[A-Za-z]:(?:\\{1,2}|\/)Users|\/Users|\/home)(?:\\{1,2}|\/)([^\\/\s'"`<>()[\]{},;]+)/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
/** Domains reserved by RFC 2606 / RFC 6761: an address there belongs to nobody, so tests may use one. */
const RESERVED_DOMAIN = /(^|\.)(example|example\.com|example\.org|example\.net|test|invalid|localhost)$/i;
// Credential shapes. Each pattern is assembled from pieces, so this file never matches itself (no self-exclusion).
// A prefix must be followed by a run of token characters, so prose that only names a prefix is not a hit.
const SECRETS = [
  new RegExp(['sk', 'ant', ''].join('-') + '[A-Za-z0-9_-]{16,}'),
  new RegExp('gh' + 'p_' + '[A-Za-z0-9]{20,}'),
  new RegExp('github' + '_pat_' + '[A-Za-z0-9_]{20,}'),
  new RegExp('AK' + 'IA' + '[0-9A-Z]{16}'),
  new RegExp('xo' + 'x[baprs]-' + '[A-Za-z0-9-]{10,}'),
  new RegExp('-----' + 'BEGIN [A-Z ]*' + 'PRIVATE' + ' KEY-----'),
];

/**
 * A raw bidirectional control: embeddings and overrides, isolates, LRM/RLM and the Arabic letter mark.
 * GitHub warns on a file that holds one, and it can make code read differently from how it runs. Written
 * with escapes only, so this file passes its own check; code and tests write such characters as `\u` escapes.
 */
const BIDI_CONTROL = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/;

/** The 1-based numbers of the lines of `text` that hold a raw bidirectional control. */
const bidiLines = (text: string): number[] =>
  text.split('\n').flatMap((line, index) => (BIDI_CONTROL.test(line) ? [index + 1] : []));

/** Every line of `text` that names a real-looking user folder, e-mail address or credential, as `line: match`. */
function realLookingData(text: string): string[] {
  return text.split('\n').flatMap((line, index) => [
    ...[...line.matchAll(USER_FOLDER)].filter(([, name]) => name !== 'dev').map(([m]) => `${index + 1}: ${m}`),
    ...[...line.matchAll(EMAIL)].filter(([, domain]) => !RESERVED_DOMAIN.test(domain ?? '')).map(([m]) => `${index + 1}: ${m}`),
    // A credential is reported by its line number only, never echoed into the test output.
    ...SECRETS.filter((pattern) => pattern.test(line)).map(() => `${index + 1}: credential-shaped text`),
  ]);
}

describe('repository hygiene', () => {
  it('ships the files a public project is expected to have', () => {
    for (const f of ['README.md', 'CHANGELOG.md', 'LICENSE', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
      '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml',
      '.github/ISSUE_TEMPLATE/config.yml', '.github/workflows/ci.yml', '.github/workflows/release.yml', 'media/icon.png'])
      expect(existsSync(at(f)), f).toBe(true);
  });

  it('localises every manifest string', () => {
    const keys = [...read('package.json').matchAll(/"%([^%"]+)%"/g)].map(([, key]) => key as string);
    const en = JSON.parse(read('package.nls.json')) as Record<string, string>;
    const tr = JSON.parse(read('package.nls.tr.json')) as Record<string, string>;

    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(en[key], `package.nls.json: ${key}`).toBeTypeOf('string');
      expect(tr[key], `package.nls.tr.json: ${key}`).toBeTypeOf('string');
    }
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
  });

  it('recognises a user folder and an e-mail address, and lets the invented ones through', () => {
    // Built from pieces, so this file itself never holds a match.
    const user = 'alice';
    const hits = realLookingData([
      `C:${'\\'}Users${'\\'}${user}${'\\'}work`,
      `'C:${'\\\\'}Users${'\\\\'}${user}'`,
      `/home${'/'}${user}/x and /Users${'/'}${user}/x`,
      `write to ${user}${'@'}mail.com`,
      `C:${'\\'}Users${'\\'}dev /home/dev a${'@'}b.example me${'@'}evil.example x${'@'}y.test`,
    ].join('\n'));

    expect(hits).toHaveLength(5);
    expect(hits.every((hit) => !hit.startsWith('5:'))).toBe(true);
  });

  it('recognises credentials and private keys', () => {
    // Built from pieces at run time, so this file never holds one.
    const filler = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const samples = [
      `key = ${'sk'}-${'ant'}-api03-${filler}`,
      `token: ${'gh'}p_${filler}`,
      `token: ${'github'}_pat_${filler}`,
      `aws ${'AK'}IA${'ABCDEFGHIJKLMNOP'}`,
      `slack ${'xo'}xb-${filler}`,
      `${'-----'}BEGIN OPENSSH ${'PRIVATE'} KEY-----`,
      'a word like task-ant- or ghp_ alone is not a token',
    ];

    expect(realLookingData(samples.join('\n')).map((hit) => hit.split(':')[0])).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('keeps real-looking data and credentials out of every tracked text file', () => {
    const scanned = trackedText();
    const files = scanned.map(({ path }) => path);
    const found = scanned.flatMap(({ path, text }) => realLookingData(text).map((hit) => `${path}:${hit}`));

    expect(files).toContain('README.md');
    for (const dotOrBare of ['.gitignore', '.vscodeignore', '.gitattributes', 'LICENSE']) expect(files).toContain(dotOrBare);
    expect(files).not.toContain('media/icon.png');
    expect(files).toContain('docs/superpowers/specs/2026-11-11-agent-rollcall-design.md');
    expect(found).toEqual([]);
  }, TREE_WALK_TIMEOUT_MS);

  it('recognises every raw bidirectional control, and not a zero-width joiner', () => {
    const controls = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c];
    const text = ['plain', 'zero-width joiner \u200D', ...controls.map((code) => `a${String.fromCharCode(code)}b`)].join('\n');

    expect(bidiLines(text)).toEqual(controls.map((_, index) => index + 3));
  });

  it('keeps raw bidirectional controls out of every tracked text file', () => {
    const scanned = trackedText();
    const found = scanned.flatMap(({ path, text }) => bidiLines(text).map((line) => `${path}:${line}`));

    expect(scanned.map(({ path }) => path)).toContain('src/model/format.ts');
    expect(found).toEqual([]);
  }, TREE_WALK_TIMEOUT_MS);

  it('documents the privacy promise and the limits', () => {
    const readme = read('README.md');

    expect(readme).toMatch(/^## Privacy\s*$/m);
    expect(readme).toMatch(/^## .*\blimits\b.*$/m);
    expect(readme).toMatch(/no telemetry/i);
  });

  it('points every relative link and image of the Markdown files at a file that exists', () => {
    const docs = ['README.md', 'README.tr.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
      '.github/PULL_REQUEST_TEMPLATE.md', 'docs/design/mockups/README.md', 'docs/guide.md', 'docs/privacy.md'];
    const broken = docs.flatMap((doc) =>
      [...read(doc).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
        .map(([, target]) => target as string)
        .filter((target) => !/^(https?:|mailto:|#)/.test(target))
        .filter((target) => !existsSync(resolve(dirname(at(doc)), decodeURIComponent(target.split('#')[0] ?? ''))))
        .map((target) => `${doc}: ${target}`),
    );

    expect(broken).toEqual([]);
  });

  it('gives the manifest a 256 × 256 PNG icon and packages the changelog', () => {
    const pkg = JSON.parse(read('package.json')) as { icon?: string };
    const png = readFileSync(at(pkg.icon ?? 'missing'));

    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    // The store asks for at least 128 px; twice that stays sharp on dense screens.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([256, 256]);
    expect(read('.vscodeignore').split(/\r?\n/)).toContain('!CHANGELOG.md');
  });
});
