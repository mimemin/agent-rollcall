#!/usr/bin/env node
// Writes a synthetic Claude Code home with six invented `webshop` sessions, one in each state the
// Sessions panel shows, and keeps it alive until you stop the script. Use it to try the extension
// or to take screenshots without showing a real session.
//
//   node scripts/demo-home.mjs            a new folder under the system temp directory
//   node scripts/demo-home.mjs <folder>   a folder that does not exist yet, or an empty one
//
// Then set "agentRollcall.claudeHome" to the folder it prints (the script prints the exact line).
//
// The layout is the one docs/design/claude-code-internals.md records and test/helpers/claudeHome.ts
// writes. Every session gets one idle Node child process, so the pid in its registry file is live;
// a child also exits by itself when this script is gone. Ctrl+C, `q` + Enter, or closing the
// terminal stops the children and removes everything the script wrote. Press Enter alone to make
// the "Your turn" session's last message new again (see the note printed at start).
//
// No network, no shell: the only processes started are `process.execPath` (Node) itself.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const VERSION = '2.1.322';
const CWD = String.raw`C:\work\webshop`;
const MODEL = 'claude-sonnet-4-6';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Running subagents are touched this often, so they never look stale (the panel drops them after 30 minutes). */
const TOUCH_EVERY_MS = MINUTE;

// ---------------------------------------------------------------------------------------------
// Where to write

function usage(message) {
  process.stderr.write(`${message}\nUsage: node scripts/demo-home.mjs [an empty or new folder]\n`);
  process.exit(1);
}

/** The folder to write into and whether this script created it. Refuses anything that holds files. */
function chooseFolder(arg) {
  if (arg === undefined) return { home: realpathSync.native(mkdtempSync(join(tmpdir(), 'agent-rollcall-demo-'))), created: true };
  if (arg.startsWith('-')) usage(`Unknown option: ${arg}`);
  const home = resolve(arg);
  let entries;
  try {
    if (!statSync(home).isDirectory()) usage(`Not a folder: ${home}`);
    entries = readdirSync(home);
  } catch (err) {
    if (err?.code !== 'ENOENT') usage(`Cannot read ${home}: ${err?.message ?? err}`);
    mkdirSync(home, { recursive: true });
    return { home, created: true };
  }
  if (entries.includes('sessions') || entries.includes('projects')) {
    usage(`Refusing to write into ${home}: it looks like a real Claude Code home (it has a sessions or projects folder).`);
  }
  if (entries.length > 0) usage(`Refusing to write into ${home}: the folder is not empty.`);
  return { home, created: false };
}

// ---------------------------------------------------------------------------------------------
// Transcript entries, shaped like the ones Claude Code 2.1.319 / 2.1.322 writes

let uuid = 0;
const nextUuid = () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`;
const iso = (at) => new Date(at).toISOString();

function envelope(at, branch) {
  return {
    parentUuid: null, isSidechain: false, uuid: nextUuid(), timestamp: iso(at), userType: 'external',
    entrypoint: 'claude-vscode', cwd: CWD, version: VERSION, gitBranch: branch,
  };
}

const title = (sessionId, text) => ({ type: 'ai-title', aiTitle: text, sessionId });

const prompt = (text, at, branch) => ({
  type: 'user', ...envelope(at, branch), permissionMode: 'default', message: { role: 'user', content: text },
});

const result = (toolUseId, text, at, branch) => ({
  type: 'user', ...envelope(at, branch),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] },
  toolUseResult: text,
});

function assistant(messageId, block, at, branch, stopReason, usage) {
  return {
    type: 'assistant', ...envelope(at, branch), effort: 'high',
    message: {
      id: messageId, type: 'message', role: 'assistant', model: MODEL, content: [block],
      stop_reason: stopReason, stop_sequence: null,
      usage: {
        input_tokens: usage[0], output_tokens: usage[1],
        cache_read_input_tokens: usage[2], cache_creation_input_tokens: usage[3],
      },
    },
  };
}

const say = (id, text, at, branch, usage) => assistant(id, { type: 'text', text }, at, branch, 'end_turn', usage);
const call = (id, toolUseId, name, input, at, branch, usage) =>
  assistant(id, { type: 'tool_use', id: toolUseId, name, input }, at, branch, 'tool_use', usage);

const jsonl = (entries) => entries.map((e) => `${JSON.stringify(e)}\n`).join('');

// ---------------------------------------------------------------------------------------------
// The six sessions

/** `ago(n)` is n minutes before the script started. */
function sessions(now) {
  const ago = (minutes) => now - minutes * MINUTE;
  const big = (k) => [6, 900 + k, 180_000 + k * 1_000, 9_000];
  return [
    {
      name: 'webshop-01', status: 'waiting', waitingFor: 'input needed', startedAt: ago(95), statusAt: ago(3),
      transcript: (sid) => {
        const b = 'feature/order-form';
        return [
          prompt('Validate the order form on the client and the server.', ago(95), b),
          title(sid, 'Validate the order form'),
          say('msg_0101', 'Added the schema and wired it into both sides. Next I run the form tests with coverage.', ago(5), b, big(1)),
          call('msg_0102', 'toolu_0101', 'Bash', { command: 'npm run test -- order-form --coverage' }, ago(3), b, big(2)),
        ];
      },
    },
    {
      name: 'webshop-02', status: 'idle', startedAt: ago(80), statusAt: ago(6), yourTurn: true,
      transcript: (sid, at) => {
        const b = 'develop';
        return [
          prompt('Plan a redesign of the checkout page.', ago(80), b),
          title(sid, 'Redesign the checkout page'),
          say('msg_0201', 'I read the current page and its tests. The plan has twelve steps: layout, address form, payment ' +
            'options, order summary, error states and the rest. Shall I start with the first three?', at, b, big(3)),
        ];
      },
    },
    {
      name: 'webshop-03', status: 'busy', startedAt: ago(70), statusAt: ago(0.2),
      transcript: (sid) => {
        const b = 'fix/login-rate-limit';
        const steps = ['Counter store', 'Middleware', 'Login endpoint', 'Password reset endpoint', 'Settings page',
          'Error message', 'Audit log', 'Docs', 'Tests'];
        const todos = steps.map((content, i) => ({
          content, activeForm: content, status: i < 4 ? 'completed' : i === 4 ? 'in_progress' : 'pending',
        }));
        return [
          prompt('Rate-limit the login and password reset endpoints. Keep your task list up to date.', ago(70), b),
          title(sid, 'Rate-limit the login endpoint'),
          call('msg_0301', 'toolu_0301', 'TodoWrite', { todos }, ago(2), b, big(4)),
          result('toolu_0301', 'Todos have been modified successfully.', ago(2), b),
          say('msg_0302', 'The counter store is ready, and rateLimit() now also guards the password reset endpoint. ' +
            'Adding the limit field to the settings page, then running the API tests.', ago(1), b, big(5)),
          call('msg_0302', 'toolu_0302', 'Bash', { command: 'npm run test:api' }, ago(0.2), b, big(5)),
        ];
      },
    },
    {
      name: 'webshop-04', status: 'busy', startedAt: ago(60), statusAt: ago(14),
      transcript: (sid) => {
        const b = 'docs/api-guide';
        return [
          prompt('Write the API guide: endpoints, sample requests and error codes.', ago(60), b),
          title(sid, 'Write the API guide'),
          say('msg_0401', 'Three subagents are on it in the background: the endpoint list, sample requests and ' +
            'error codes. I will merge their parts when they finish.', ago(14), b, big(6)),
        ];
      },
      subagents: ['endpoints', 'samples', 'errors'],
    },
    {
      name: 'webshop-05', status: 'busy', startedAt: ago(50), statusAt: ago(8),
      transcript: (sid) => {
        const b = 'develop';
        return [
          prompt('Run the end-to-end suite and tell me what fails.', ago(50), b),
          title(sid, 'Run the end-to-end suite'),
          say('msg_0501', 'The end-to-end suite is running in the background. It takes about ten minutes; ' +
            'I will report the failures when it is done.', ago(8), b, big(7)),
        ];
      },
    },
    {
      name: 'webshop-06', status: 'idle', startedAt: ago(3 * 24 * 60), statusAt: ago(2 * 24 * 60),
      transcript: (sid) => {
        const b = 'feature/gift-wrap';
        return [
          prompt('Let customers add gift wrapping at checkout.', ago(2 * 24 * 60 + 30), b),
          title(sid, 'Add gift wrapping option'),
          say('msg_0601', 'Gift wrapping is a checkout option now, priced per item and covered by tests.', ago(2 * 24 * 60), b, big(8)),
        ];
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// Writing, keeping alive, cleaning up

const { home, created } = chooseFolder(process.argv[2]);
/** The only entries this script writes at the top of the folder. */
const WRITTEN = ['sessions', 'projects'];
const children = [];
const running = [];
let cleaned = false;
let ticker;

/** Stops the children and removes what this script wrote. Synchronous, so it also runs on 'exit'. */
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  clearInterval(ticker);
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }
  try {
    // A folder this script made is removed whole; in a folder you gave it, only what it wrote there goes.
    const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (created) remove(home);
    else for (const entry of WRITTEN) remove(join(home, entry));
  } catch (err) {
    process.stderr.write(`Could not remove everything under ${home}: ${err?.message ?? err}\n`);
  }
}

function stop(code = 0) {
  cleanup();
  process.exit(code);
}

process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => stop(0));
process.on('uncaughtException', (err) => {
  process.stderr.write(`${err?.stack ?? err}\n`);
  stop(1);
});

/** One child that does nothing but wait, and leaves when this script's process is gone. */
function idleChild() {
  const code = 'const p = Number(process.argv[1]); setInterval(() => { try { process.kill(p, 0); } catch { process.exit(0); } }, 2000);';
  const child = spawn(process.execPath, ['-e', code, String(process.pid)], { stdio: 'ignore', windowsHide: true, shell: false });
  children.push(child);
  return child;
}

const slug = CWD.replace(/[^A-Za-z0-9-]/g, '-');
const projects = join(home, 'projects', slug);
mkdirSync(join(home, 'sessions'), { recursive: true });
mkdirSync(projects, { recursive: true });

const startedAt = Date.now();
let yourTurnFile;
let yourTurnSession;

sessions(startedAt).forEach((s, index) => {
  const child = idleChild();
  const sessionId = `00000000-0000-4000-a000-0000000000${String(index + 1).padStart(2, '0')}`;
  const registry = {
    pid: child.pid, sessionId, cwd: CWD, startedAt: s.startedAt, procStart: String(s.startedAt), version: VERSION,
    kind: 'interactive', entrypoint: 'claude-vscode', name: s.name, status: s.status,
    ...(s.waitingFor ? { waitingFor: s.waitingFor } : {}),
    statusUpdatedAt: s.statusAt, updatedAt: s.statusAt,
  };
  writeFileSync(join(home, 'sessions', `${child.pid}.json`), JSON.stringify(registry), 'utf8');
  const file = join(projects, `${sessionId}.jsonl`);
  writeFileSync(file, jsonl(s.transcript(sessionId, s.statusAt)), 'utf8');
  if (s.yourTurn) {
    yourTurnFile = file;
    yourTurnSession = sessionId;
  }

  if (s.subagents) {
    const dir = join(projects, sessionId, 'subagents');
    mkdirSync(dir, { recursive: true });
    s.subagents.forEach((id, k) => {
      const at = startedAt - (k + 1) * 20 * SECOND;
      const entries = [
        prompt(`Draft the ${id} section of the API guide.`, startedAt - 14 * MINUTE, 'docs/api-guide'),
        say(`msg_04a${k}`, `Drafting the ${id} section.`, at, 'docs/api-guide', [4, 600, 40_000 + k * 5_000, 3_000]),
      ];
      const transcript = join(dir, `agent-${id}.jsonl`);
      writeFileSync(transcript, jsonl(entries), 'utf8');
      // A running subagent's meta file has no `finished` key at all.
      writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', requestShape: 'background' }), 'utf8');
      running.push(transcript);
    });
  }
});

ticker = setInterval(() => {
  const now = new Date();
  for (const file of running) {
    try {
      utimesSync(file, now, now);
    } catch {
      // removed under us; nothing to keep alive
    }
  }
}, TOUCH_EVERY_MS);

/** Appends a fresh copy of the "Your turn" session's last message, so it is newer than any seen mark. */
function refreshYourTurn() {
  const at = Date.now();
  const entry = say('msg_0202', 'I read the current page and its tests. The plan has twelve steps: layout, address form, ' +
    'payment options, order summary, error states and the rest. Shall I start with the first three?', at, 'develop', [6, 40, 1_000, 0]);
  appendFileSync(yourTurnFile, jsonl([entry]), 'utf8');
  process.stdout.write(`The "Your turn" session (${yourTurnSession}) has a new last message.\n`);
}

const setting = `"agentRollcall.claudeHome": ${JSON.stringify(home)}`;
process.stdout.write([
  `Demo Claude home with ${children.length} live sessions: ${home}`,
  '',
  'Add this line to your VS Code settings (JSON) and open the Sessions view:',
  `  ${setting}`,
  '',
  'The panel marks a session as new against the moment it first ran. If "Redesign the checkout page"',
  'shows as Idle, press Enter here to give it a new last message. If "Add gift wrapping option" shows as',
  '"Your turn", click it once.',
  '',
  'Enter: refresh the "Your turn" session.  q + Enter or Ctrl+C: stop and remove the folder.',
  '',
].join('\n'));

const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  if (line.trim().toLowerCase() === 'q') stop(0);
  else if (line.trim() === '') refreshYourTurn();
});
// A terminal sends Ctrl+C to readline, not to the process, while it reads.
input.on('SIGINT', () => stop(0));
