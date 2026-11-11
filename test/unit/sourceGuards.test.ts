import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(ROOT, 'src');
const WEBVIEW = join(SRC, 'webview');

const FORBIDDEN_EVERYWHERE = [
  /\bchild_process\b/, /\bpowershell\b/i, /\bpwsh\b/i,
  // A network module named anywhere: `from '…'`, `import '…'`, `import('…')`, `require('…')`.
  /['"](node:)?(https?|http2|net|tls|dgram)['"]/,
  /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\.credentials\.json/, /--resume\b/,
];
const FORBIDDEN_IN_WEBVIEW = [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\.write\b/];

// Checked against CSS declaration values only, so selectors (`#app`, `.red-flag`) and property names never trip them.
// `transparent`, `currentColor` and `inherit` stay allowed: they carry no palette of their own.
const NAMED_COLOURS = [
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black', 'blanchedalmond', 'blue',
  'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue', 'cornsilk',
  'crimson', 'cyan', 'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki',
  'darkmagenta', 'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
  'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink', 'deepskyblue',
  'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen', 'fuchsia', 'gainsboro', 'ghostwhite',
  'gold', 'goldenrod', 'gray', 'green', 'greenyellow', 'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory',
  'khaki', 'lavender', 'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon', 'lightseagreen',
  'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue', 'lightyellow', 'lime', 'limegreen', 'linen',
  'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen',
  'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
  'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange', 'orangered', 'orchid',
  'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff', 'peru', 'pink', 'plum',
  'powderblue', 'purple', 'rebeccapurple', 'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown',
  'seagreen', 'seashell', 'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen',
  'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet', 'wheat', 'white', 'whitesmoke', 'yellow',
  'yellowgreen',
];
const FORBIDDEN_IN_CSS_VALUES = [
  /#[0-9a-fA-F]{3,8}\b/,
  // Every colour function; `color-mix(` too, since its arguments cannot be proven theme-only by a regex.
  /(?<![\w-])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i,
  new RegExp(`(?<![\\w-])(${NAMED_COLOURS.join('|')})(?![\\w-])`, 'i'),
];

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

const shortName = (file: string): string => relative(ROOT, file).split(sep).join('/');

/** Every line of `files` that matches one of `patterns`, as `file:line: text`. */
function violations(files: string[], patterns: RegExp[]): string[] {
  return files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        patterns.some((pattern) => pattern.test(line)) ? [`${shortName(file)}:${index + 1}: ${line.trim()}`] : [],
      ),
  );
}

/**
 * Every declaration in the stylesheets whose value matches one of `patterns`, as `file:line: property: value`.
 * Comments are blanked first (keeping line breaks). A declaration is `property: value` ended by `;` or `}`, so a
 * selector such as `a:hover {` is never read as one.
 */
function cssValueViolations(files: string[], patterns: RegExp[]): string[] {
  const declaration = /(?<=^|[{;\s])(-{0,2}[A-Za-z][\w-]*)\s*:([^;{}]*)(?=[;}]|$)/g;
  return files.flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
    return [...css.matchAll(declaration)]
      .filter(([, , value]) => patterns.some((pattern) => pattern.test(value ?? '')))
      .map((match) => {
        const line = css.slice(0, match.index).split('\n').length;
        return `${shortName(file)}:${line}: ${match[1]}:${(match[2] ?? '').replace(/\s+/g, ' ')}`;
      });
  });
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
    const stylesheets = filesUnder(WEBVIEW).filter((file) => file.endsWith('.css'));

    expect(stylesheets.length).toBeGreaterThan(0);
    expect(cssValueViolations(stylesheets, FORBIDDEN_IN_CSS_VALUES)).toEqual([]);
  });
});
