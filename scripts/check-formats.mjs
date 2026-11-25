#!/usr/bin/env node
// Checks the Claude Code, Codex and GitHub Copilot files on this machine against the shapes this build reads. Run it
// after one of those tools has been updated: the files are undocumented and move under updates, and
// the panel reports only what its live sessions show. This reads every file.
//
//   node scripts/check-formats.mjs                        ~/.claude ($CLAUDE_CONFIG_DIR), ~/.codex ($CODEX_HOME), ~/.copilot ($COPILOT_HOME)
//   node scripts/check-formats.mjs --claude <dir> --codex <dir> --copilot <dir> --agent-host-db <file>
//
// The last one is VS Code's own record of its Chat view sessions (User/globalStorage/agent-host.db), which the
// Copilot cards open by. It is looked for in VS Code's usual place unless --copilot names another home.
//
// Read-only. It prints counts, versions, type names and the kinds of shape the readers did not know;
// never a message, a title, a command, a session id or a path below the home folder.
//
// Exit code 1 when a reader met a shape a state depends on and did not know (the same kinds the
// panel reports, see docs/design/*-internals.md), else 0. Entry types the readers do not read are
// listed, not failed: most updates add some, and a state needs none of them until the readers do.
import { build } from 'esbuild';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** A file above this size is counted and skipped. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** The TypeScript module at `relative` under the repository, bundled in memory and loaded. */
async function load(relative) {
  const result = await build({
    entryPoints: [join(ROOT, relative)], bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
  });
  const module = { exports: {} };
  // Runs the bundle of this repository's own source, as `require` would; nothing read from a home folder goes in here.
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
  return module.exports;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--claude' && argv[i + 1] !== undefined) out.claude = resolve(argv[++i]);
    else if (argv[i] === '--codex' && argv[i + 1] !== undefined) out.codex = resolve(argv[++i]);
    else if (argv[i] === '--copilot' && argv[i + 1] !== undefined) out.copilot = resolve(argv[++i]);
    else if (argv[i] === '--agent-host-db' && argv[i + 1] !== undefined) out.agentHostDb = resolve(argv[++i]);
    else {
      console.error(`Unknown argument: ${argv[i]}`);
      process.exit(2);
    }
  }
  return out;
}

/** Every file under `dir` (recursively) whose name passes `keep`; none when the folder is missing. */
function filesUnder(dir, keep) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && keep(entry.name)) out.push(path);
    }
  };
  walk(dir);
  return out;
}

/** The parsed JSON of each line of `file`; a line that is not JSON is yielded as undefined. */
async function* jsonLines(file) {
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    try {
      yield JSON.parse(line);
    } catch {
      yield undefined;
    }
  }
}

const count = (counter, key) => counter.set(key, (counter.get(key) ?? 0) + 1);
const listed = (counter) => [...counter.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => `${key} ${n}`).join(', ') || 'none';
const only = (counter, known) => [...counter.keys()].filter((key) => !known.includes(key)).sort();

/** Versions sorted as dotted numbers, oldest first. */
function sortVersions(versions) {
  const parts = (v) => v.split('.').map((p) => Number(p));
  return [...versions].sort((a, b) => {
    const pa = parts(a);
    const pb = parts(b);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0 && !Number.isNaN(d)) return d;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

async function checkClaude(home) {
  const { parseRegistryEntry } = await load('src/sources/claude/registry.ts');
  const { TranscriptAccumulator, KNOWN_ENTRY_TYPES } = await load('src/sources/claude/transcript.ts');
  const report = { tool: 'Claude Code', home, unknown: new Map(), versions: new Set(), lines: [] };
  if (!existsSync(home)) {
    report.lines.push('folder not found');
    return report;
  }

  const registryFiles = filesUnder(join(home, 'sessions'), (name) => /^\d+\.json$/.test(name));
  const kinds = new Map();
  let entries = 0;
  for (const file of registryFiles) {
    let entry;
    try {
      entry = parseRegistryEntry(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (entry === undefined) continue;
    entries++;
    if (entry.version !== undefined) report.versions.add(entry.version);
    if (entry.kind !== undefined) count(kinds, entry.kind);
    if (entry.statusUnknown === true) count(report.unknown, 'registry-status');
  }
  report.lines.push(`registry: ${entries} entries of ${registryFiles.length} files; kind values: ${listed(kinds)}`);

  const transcripts = filesUnder(join(home, 'projects'), (name) => name.endsWith('.jsonl'));
  const types = new Map();
  let read = 0;
  let skipped = 0;
  let subagents = 0;
  for (const file of transcripts) {
    if (statSync(file).size > MAX_FILE_BYTES) {
      skipped++;
      continue;
    }
    if (/[\\/]subagents[\\/]/.test(file)) subagents++;
    const acc = new TranscriptAccumulator();
    for await (const entry of jsonLines(file)) {
      if (typeof entry !== 'object' || entry === null) continue;
      if (typeof entry.type === 'string') count(types, entry.type);
      acc.add(entry);
    }
    read++;
    const summary = acc.summary();
    if (summary.version !== undefined) report.versions.add(summary.version);
    for (const kind of summary.formatNotes ?? []) count(report.unknown, kind);
  }
  report.lines.push(`transcripts: ${read} read (${subagents} of subagents), ${skipped} skipped as larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  report.lines.push(`entry types not read: ${only(types, KNOWN_ENTRY_TYPES).join(', ') || 'none'}`);

  const shapes = new Map();
  for (const file of filesUnder(join(home, 'projects'), (name) => /^agent-.+\.meta\.json$/.test(name))) {
    try {
      const meta = JSON.parse(readFileSync(file, 'utf8'));
      count(shapes, typeof meta.requestShape === 'string' ? meta.requestShape : '(none)');
    } catch {
      count(shapes, '(unreadable)');
    }
  }
  report.lines.push(`subagent requestShape values: ${listed(shapes)}`);
  return report;
}

async function checkCodex(home) {
  const { RolloutAccumulator, KNOWN_LINE_TYPES, KNOWN_EVENT_TYPES, KNOWN_ITEM_TYPES } = await load('src/sources/codex/rollout.ts');
  const report = { tool: 'Codex', home, unknown: new Map(), versions: new Set(), lines: [] };
  if (!existsSync(home)) {
    report.lines.push('folder not found');
    return report;
  }
  const files = filesUnder(join(home, 'sessions'), (name) => name.endsWith('.jsonl'));
  const types = new Map();
  const events = new Map();
  const items = new Map();
  const originators = new Map();
  let read = 0;
  let skipped = 0;
  for (const file of files) {
    if (statSync(file).size > MAX_FILE_BYTES) {
      skipped++;
      continue;
    }
    const acc = new RolloutAccumulator();
    for await (const entry of jsonLines(file)) {
      if (typeof entry !== 'object' || entry === null) continue;
      if (typeof entry.type === 'string') count(types, entry.type);
      const payload = entry.payload;
      if (typeof payload === 'object' && payload !== null && typeof payload.type === 'string') {
        if (entry.type === 'event_msg') count(events, payload.type);
        if (entry.type === 'response_item') count(items, payload.type);
      }
      acc.add(entry);
    }
    read++;
    const summary = acc.summary();
    if (summary.version !== undefined) report.versions.add(summary.version);
    if (summary.originator !== undefined) count(originators, summary.originator);
    for (const kind of summary.formatNotes ?? []) count(report.unknown, kind);
  }
  report.lines.push(`session files: ${read} read, ${skipped} skipped as larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  report.lines.push(`line types not read: ${only(types, KNOWN_LINE_TYPES).join(', ') || 'none'}`);
  report.lines.push(`event types not read: ${only(events, KNOWN_EVENT_TYPES).join(', ') || 'none'}`);
  report.lines.push(`item types not read: ${only(items, KNOWN_ITEM_TYPES).join(', ') || 'none'}`);
  report.lines.push(`originator values: ${listed(originators)}`);
  return report;
}

/** VS Code's agent-host database in its usual place on this platform. */
function defaultAgentHostDb() {
  const config = process.platform === 'win32' ? process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config');
  return join(config, 'Code', 'User', 'globalStorage', 'agent-host.db');
}

/** How many Chat view sessions VS Code's record names, and gives a title. A record this build cannot read is a shape not known. */
async function hostRecordLine(report, sessions, database) {
  const label = 'Chat view sessions in VS Code\'s own record';
  if (database === undefined) return `${label}: not checked (pass --agent-host-db <file>)`;
  if (!existsSync(database)) return `${label}: database not found`;
  const { CHATS_OF_SESSION, SESSION_TITLES, UNREAD_CHATS, findHostSession, openWithNodeSqlite, sessionTitles } = await load('src/tools/copilot/agentHost.ts');
  let db;
  try {
    db = openWithNodeSqlite(database);
  } catch {
    return `${label}: not checked (this Node has no SQLite)`;
  }
  try {
    db.rows(`${CHATS_OF_SESSION} LIMIT 0`, '%');
    db.rows(`${UNREAD_CHATS} LIMIT 0`);
    db.rows(`${SESSION_TITLES} LIMIT 0`);
  } catch {
    count(report.unknown, 'agent-host-record');
    return `${label}: not in the shape this build reads`;
  } finally {
    db.close();
  }
  const named = sessions.filter((id) => findHostSession([database], id) !== undefined).length;
  const titles = sessionTitles([database]);
  const titled = sessions.filter((id) => titles.has(id)).length;
  return `${label}: ${named} of ${sessions.length} named, ${titled} with a title`;
}

async function checkCopilot(home, hostDatabase) {
  const { CopilotAccumulator, KNOWN_EVENT_TYPES } = await load('src/sources/copilot/events.ts');
  const { parseWorkspace, CHAT_CLIENT, TERMINAL_CLIENT } = await load('src/sources/copilot/paths.ts');
  const report = { tool: 'GitHub Copilot', home, unknown: new Map(), versions: new Set(), lines: [] };
  if (!existsSync(home)) {
    report.lines.push('folder not found');
    return report;
  }
  const files = filesUnder(join(home, 'session-state'), (name) => name === 'events.jsonl');
  const types = new Map();
  const clients = new Map();
  const chatSessions = [];
  let read = 0;
  let skipped = 0;
  for (const file of files) {
    if (statSync(file).size > MAX_FILE_BYTES) {
      skipped++;
      continue;
    }
    const acc = new CopilotAccumulator();
    for await (const entry of jsonLines(file)) {
      if (typeof entry !== 'object' || entry === null) continue;
      if (typeof entry.type === 'string') count(types, entry.type);
      acc.add(entry);
    }
    read++;
    const summary = acc.summary();
    if (summary.version !== undefined) report.versions.add(summary.version);
    for (const kind of summary.formatNotes ?? []) count(report.unknown, kind);
    const workspace = join(dirname(file), 'workspace.yaml');
    const client = existsSync(workspace) ? parseWorkspace(readFileSync(workspace, 'utf8')).client : undefined;
    if (client !== undefined) {
      count(clients, client);
      if (client !== CHAT_CLIENT && client !== TERMINAL_CLIENT) count(report.unknown, 'client-name');
      if (client === CHAT_CLIENT) chatSessions.push(basename(dirname(file)));
    }
  }
  report.lines.push(`session files: ${read} read, ${skipped} skipped as larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  report.lines.push(`event types not read: ${only(types, KNOWN_EVENT_TYPES).join(', ') || 'none'}`);
  report.lines.push(`client values: ${listed(clients)}`);
  report.lines.push(await hostRecordLine(report, chatSessions, hostDatabase));
  return report;
}

function print(report) {
  console.log(`${report.tool} (${report.home})`);
  for (const line of report.lines) console.log(`  ${line}`);
  const versions = sortVersions(report.versions);
  if (versions.length > 0) console.log(`  versions seen: ${versions[0]} … ${versions[versions.length - 1]} (${versions.length})`);
  console.log(`  shapes not known: ${listed(report.unknown)}`);
}

const options = parseArgs(process.argv.slice(2));
const env = process.env;
const claudeHome = options.claude ?? (env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude'));
const codexHome = options.codex ?? (env.CODEX_HOME?.trim() || join(homedir(), '.codex'));
const copilotHome = options.copilot ?? (env.COPILOT_HOME?.trim() || join(homedir(), '.copilot'));
const hostDatabase = options.agentHostDb ?? (options.copilot === undefined ? defaultAgentHostDb() : undefined);
const reports = [await checkClaude(claudeHome), await checkCodex(codexHome), await checkCopilot(copilotHome, hostDatabase)];
for (const report of reports) print(report);
const failed = reports.filter((report) => report.unknown.size > 0);
if (failed.length === 0) {
  console.log('Result: every shape the states depend on was found as this build expects it.');
} else {
  console.log(`Result: ${failed.map((r) => r.tool).join(' and ')} wrote a shape this build does not know. Read the kind up in docs/design/ and update the reader.`);
  process.exitCode = 1;
}
