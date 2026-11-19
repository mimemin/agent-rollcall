#!/usr/bin/env node
// Looks for circular imports in the TypeScript source: a module that, through its imports, ends up importing itself.
// A cycle makes the order of module start-up matter, and the bundle can then hand a module an export that is not
// set yet. Imports of types only are left out, since nothing of them is left at run time.
//
//   node scripts/check-cycles.mjs           the extension's source, src/
//   node scripts/check-cycles.mjs <folder>  another folder of .ts files
//
// It uses the TypeScript the project already has, and reads only the files under the folder. Only imports with a
// relative path count; packages and Node's own modules are not followed. Exit code 1 when there is a cycle, else 0.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const folder = resolve(process.argv[2] ?? join(ROOT, 'src'));

/** Every .ts file under `dir`, declaration files left out. */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** The file a relative import names: the path with `.ts`, or the folder's `index.ts`; undefined for anything else. */
function resolveImport(from, specifier) {
  if (!specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(from), specifier.replace(/\.(js|ts)$/, ''));
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/** Whether an import or export statement brings only types. */
function typeOnly(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (clause === undefined) return false;
    if (clause.isTypeOnly) return true;
    const bindings = clause.namedBindings;
    return clause.name === undefined && bindings !== undefined && ts.isNamedImports(bindings)
      && bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
  }
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return clause !== undefined && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((element) => element.isTypeOnly);
}

/** The files `file` imports a value from, in the order of its statements. */
function importsOf(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const found = [];
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    if (node.moduleSpecifier === undefined || !ts.isStringLiteral(node.moduleSpecifier) || typeOnly(node)) continue;
    const target = resolveImport(file, node.moduleSpecifier.text);
    if (target !== undefined && !found.includes(target)) found.push(target);
  }
  return found;
}

/** Each cycle once, as the files from its first one back to it, found by a depth-first walk in a stable order. */
function cycles(graph) {
  const found = [];
  const seen = new Set();
  const state = new Map();
  const walk = (file, path) => {
    state.set(file, 'open');
    path.push(file);
    for (const next of graph.get(file) ?? []) {
      if (state.get(next) === 'open') {
        const cycle = [...path.slice(path.indexOf(next)), next];
        const key = [...cycle.slice(0, -1)].sort().join('\n');
        if (!seen.has(key)) {
          seen.add(key);
          found.push(cycle);
        }
      } else if (!state.has(next)) {
        walk(next, path);
      }
    }
    path.pop();
    state.set(file, 'done');
  };
  for (const file of [...graph.keys()].sort()) if (!state.has(file)) walk(file, []);
  return found;
}

const files = sourceFiles(folder).sort();
const graph = new Map(files.map((file) => [file, importsOf(file)]));
const edges = [...graph.values()].reduce((sum, targets) => sum + targets.length, 0);
const name = (file) => relative(folder, file).split(sep).join('/');
console.log(`${files.length} files, ${edges} ${edges === 1 ? 'import' : 'imports'} between them`);
const found = cycles(graph);
if (found.length === 0) {
  console.log('Result: no circular imports.');
} else {
  for (const cycle of found) console.log(`  cycle: ${cycle.map(name).join(' -> ')}`);
  console.log(`Result: ${found.length} circular ${found.length === 1 ? 'import' : 'imports'}.`);
  process.exitCode = 1;
}
