import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(ROOT, 'src');
const WEBVIEW = join(SRC, 'webview');
const STYLES = join(WEBVIEW, 'styles.css');

const FORBIDDEN_EVERYWHERE = [
  /\bchild_process\b/, /\bpowershell\b/i, /from ['"]node:(https?|net|tls|dgram)['"]/, /from ['"](https?|net|tls|dgram)['"]/,
  /\bfetch\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\.credentials\.json/, /--resume\b/,
];
const FORBIDDEN_IN_WEBVIEW = [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\.write\b/];
const FORBIDDEN_IN_CSS = [/#[0-9a-fA-F]{3,8}\b/, /\brgba?\(/, /\bhsla?\(/];

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** Every line of `files` that matches one of `patterns`, as `file:line: text`. */
function violations(files: string[], patterns: RegExp[]): string[] {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        patterns.some((pattern) => pattern.test(line))
          ? [`${relative(ROOT, file).split(sep).join('/')}:${index + 1}: ${line.trim()}`]
          : [],
      ),
  );
}

describe('source guards', () => {
  it('src has no network, process-spawning or credential access', () => {
    const files = filesUnder(SRC);

    expect(files.length).toBeGreaterThan(0);
    expect(violations(files, FORBIDDEN_EVERYWHERE)).toEqual([]);
  });

  it('webview code never builds HTML from strings', () => {
    expect(violations(filesUnder(WEBVIEW), FORBIDDEN_IN_WEBVIEW)).toEqual([]);
  });

  it('styles.css takes every colour from the theme', () => {
    const files = existsSync(STYLES) ? [STYLES] : [];

    expect(violations(files, FORBIDDEN_IN_CSS)).toEqual([]);
  });
});
