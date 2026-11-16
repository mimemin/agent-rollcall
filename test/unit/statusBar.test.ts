import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import { buildStatus, defuseAutolinks, OPEN_PANEL_COMMAND, toTooltip, type StatusModel } from '../../src/view/statusBar';
import { getStrings } from '../../src/view/strings';

const strings = getStrings('en');

const record = (sessionId: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id: `claude-code:${sessionId}`,
  source: 'claude-code',
  sessionId,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  title: `webshop ${sessionId}`,
  ...over,
});

/** Records every call `toTooltip` makes, in order. */
function capture(model: StatusModel, s = strings): { text: string[]; markdown: string[]; all: string[] } {
  const calls = { text: [] as string[], markdown: [] as string[], all: [] as string[] };
  toTooltip(model, s, {
    appendText: (t) => { calls.text.push(t); calls.all.push(`T:${t}`); },
    appendMarkdown: (t) => { calls.markdown.push(t); calls.all.push(`M:${t}`); },
  });
  return calls;
}

const LINK = `[Open the Sessions panel](command:${OPEN_PANEL_COMMAND})`;

describe('buildStatus', () => {
  it('counts the active sessions and lists them: those that need the user first, then the rest', () => {
    const records = [
      record('a', { state: 'yourTurn', startedAt: 1, lastOutput: 'All tests pass.' }),
      record('b', { state: 'working', startedAt: 2, activity: 'Bash: npm run test:api', lastOutput: 'Running the API tests.' }),
      record('c', { state: 'waitingForYou', startedAt: 3, stateDetail: 'input needed · Bash: npm run test' }),
      record('d', { state: 'idle', startedAt: 4 }),
      record('e', { state: 'yourTurn', startedAt: 5, lastOutput: 'Done.' }),
      record('f', { state: 'waitingOnSubagents', startedAt: 6, lastOutput: 'Three agents are writing.' }),
    ];

    const model = buildStatus(records, strings);

    expect(model.text).toBe('$(agent-rollcall-logo) Sessions: 5');
    expect(model.count).toBe(5);
    expect(model.needing).toBe(3);
    expect(model.lines).toEqual([
      { state: 'Waiting for you', title: 'webshop c', excerpt: 'input needed · Bash: npm run test' },
      { state: 'Your turn', title: 'webshop a', excerpt: 'All tests pass.' },
      { state: 'Your turn', title: 'webshop e', excerpt: 'Done.' },
      { state: 'Working', title: 'webshop b', excerpt: '' },
      { state: 'Waiting on subagents', title: 'webshop f', excerpt: 'Three agents are writing.' },
    ]);
  });

  it('counts a working session although nobody needs the user', () => {
    const model = buildStatus([record('a'), record('b', { state: 'idle' })], strings);

    expect(model.text).toBe('$(agent-rollcall-logo) Sessions: 1');
    expect(model.count).toBe(1);
    expect(model.needing).toBe(0);
    expect(model.lines).toEqual([{ state: 'Working', title: 'webshop a', excerpt: '' }]);
    expect(model.anyWaiting).toBe(false);
    expect(model.aria).toBe('1 active session. No session needs you');
  });

  it('is quiet when every session is idle', () => {
    const model = buildStatus([record('a', { state: 'idle' }), record('b', { state: 'idle' })], strings);

    expect(model.text).toBe('$(agent-rollcall-logo) Sessions');
    expect(model.count).toBe(0);
    expect(model.lines).toEqual([]);
    expect(model.aria).toBe('No active sessions');
  });

  it('orders each group like the cards: the remembered order first, then start time', () => {
    const records = [
      record('a', { state: 'yourTurn', startedAt: 1 }),
      record('b', { state: 'waitingForYou', startedAt: 2 }),
      record('c', { state: 'yourTurn', startedAt: 3 }),
      record('d', { state: 'waitingForYou', startedAt: 4 }),
    ];

    const model = buildStatus(records, strings, ['claude-code:c', 'claude-code:d']);

    expect(model.lines.map((l) => l.title)).toEqual(['webshop d', 'webshop b', 'webshop c', 'webshop a']);
  });

  it('lists at most ten sessions and keeps the full count', () => {
    const records = Array.from({ length: 13 }, (_, i) => record(`s${String(i).padStart(2, '0')}`, { state: 'yourTurn', startedAt: i }));

    const model = buildStatus(records, strings);

    expect(model.count).toBe(13);
    expect(model.text).toBe('$(agent-rollcall-logo) Sessions: 13');
    expect(model.lines).toHaveLength(10);
    expect(model.lines[9]?.title).toBe('webshop s09');
  });

  it('falls back to the peer name, clamps the title to 60 characters and puts it on one line', () => {
    const long = 'webshop '.repeat(20);
    const records = [
      record('a', { state: 'yourTurn', title: undefined, peerName: 'brisk-otter', startedAt: 1 }),
      record('b', { state: 'yourTurn', title: long, startedAt: 2 }),
      record('c', { state: 'yourTurn', title: 'fix\ncheckout\tflow', startedAt: 3 }),
      record('d', { state: 'yourTurn', title: undefined, peerName: undefined, startedAt: 4 }),
    ];

    const lines = buildStatus(records, strings).lines;

    expect(lines[0]?.title).toBe('brisk-otter');
    expect(lines[1]?.title.length).toBe(60);
    expect(lines[1]?.title.endsWith('…')).toBe(true);
    expect(lines[1]?.title.startsWith('webshop webshop')).toBe(true);
    expect(lines[2]?.title).toBe('fix checkout flow');
    expect(lines[3]?.title).toBe('');
  });

  it('takes the end of the last output on one line, and what a waiting session waits for', () => {
    const tail = 'x'.repeat(70) + ' the end.';
    const records = [
      record('a', { state: 'yourTurn', lastOutput: `Start of a long answer\n\n${'y'.repeat(200)}\n${tail}`, startedAt: 1 }),
      record('b', { state: 'yourTurn', lastOutput: 'line one\nline two\t\ttabbed\r\n  end', startedAt: 2 }),
      record('c', { state: 'waitingForYou', stateDetail: 'question\nWhich branch?', lastOutput: 'ignored', startedAt: 3 }),
      record('d', { state: 'waitingForYou', startedAt: 4, lastOutput: 'not a reason' }),
    ];

    const lines = buildStatus(records, strings).lines;

    const [waitingDetail, waitingUnknown, longOutput, shortOutput] = lines;
    expect(waitingDetail?.excerpt).toBe('question Which branch?');
    expect(waitingUnknown?.excerpt).toBe('');
    expect(longOutput?.excerpt).toBe('…' + ('y'.repeat(200) + ' ' + tail).slice(-80));
    expect(longOutput?.excerpt.includes('Start')).toBe(false);
    expect(shortOutput?.excerpt).toBe('line one line two tabbed end');
  });

  // What a working session does changes with every tool call, and an open hover is redrawn at every change.
  it('shows no excerpt for a working session: neither what it is doing nor what it said last', () => {
    const records = [
      record('a', { state: 'working', activity: 'Bash: npm run test', lastOutput: 'Running the tests.' }),
      record('b', { state: 'working', lastOutput: 'Reading the cart module.', startedAt: 2 }),
    ];

    expect(buildStatus(records, strings).lines.map((l) => l.excerpt)).toEqual(['', '']);
  });

  it('keeps the last output of a session that waits on subagents or background work', () => {
    const records = [
      record('a', { state: 'waitingOnSubagents', activeSubagents: 1, lastOutput: 'The reviewer runs; I continue when it reports.', startedAt: 1 }),
      record('b', { state: 'waitingOnBackground', lastOutput: 'The build still runs.', startedAt: 2 }),
    ];

    expect(buildStatus(records, strings).lines.map((l) => l.excerpt)).toEqual([
      'The reviewer runs; I continue when it reports.', 'The build still runs.',
    ]);
  });

  it('shows no excerpt for a session still loading', () => {
    const records = [
      record('a', { state: 'yourTurn', loading: true, lastOutput: 'half read' }),
      record('b', { state: 'waitingForYou', loading: true, stateDetail: 'input needed', startedAt: 2 }),
    ];

    expect(buildStatus(records, strings).lines.map((l) => l.excerpt)).toEqual(['', '']);
  });

  it('flags waiting only when a session is waiting for the user, not for a turn alone', () => {
    expect(buildStatus([record('a', { state: 'yourTurn' })], strings).anyWaiting).toBe(false);
    expect(buildStatus([record('a', { state: 'yourTurn' }), record('b', { state: 'waitingForYou' })], strings).anyWaiting)
      .toBe(true);
  });

  it('says how many sessions are active and how many need the user, as full sentences', () => {
    const many = [record('a', { state: 'yourTurn' }), record('b', { state: 'waitingForYou' }), record('c', { state: 'working' })];

    expect(buildStatus([], strings).aria).toBe('No active sessions');
    expect(buildStatus([record('a', { state: 'yourTurn' })], strings).aria).toBe('1 active session. 1 session needs you');
    expect(buildStatus(many, strings).aria).toBe('3 active sessions. 2 sessions need you');
    expect(buildStatus(many, getStrings('tr')).aria).toBe('3 etkin oturum. 2 oturum sizi bekliyor');
    expect(buildStatus([], getStrings('tr')).aria).toBe('Etkin oturum yok');
    expect(buildStatus([], getStrings('tr')).text).toBe('$(agent-rollcall-logo) Oturumlar');
    expect(buildStatus(many, getStrings('tr')).text).toBe('$(agent-rollcall-logo) Oturumlar: 3');
  });

  it('says only the view title until the sessions have been read once', () => {
    const before = buildStatus([], strings, [], false);

    expect(before.aria).toBe('Sessions');
    expect(before.text).toBe('$(agent-rollcall-logo) Sessions');
    expect(buildStatus([], getStrings('tr'), [], false).aria).toBe('Oturumlar');
    expect(buildStatus([], strings, [], true).aria).toBe('No active sessions');
    // A session already known to need the user is not a guess.
    expect(buildStatus([record('a', { state: 'yourTurn' })], strings, [], false).aria).toBe('1 active session. 1 session needs you');
    // That nobody needs the user is one: it is left out until everything has been read.
    expect(buildStatus([record('a')], strings, [], false).aria).toBe('1 active session');
    expect(buildStatus([record('a'), record('b', { state: 'idle', loading: true })], strings, [], true).aria).toBe('1 active session');
  });

  it('keeps the loading wording while a record has not been read to its end', () => {
    const loading = buildStatus([record('a', { state: 'idle', loading: true }), record('b', { state: 'idle' })], strings, [], true);
    const read = buildStatus([record('a', { state: 'idle' }), record('b', { state: 'idle' })], strings, [], true);

    expect(loading.aria).toBe('Sessions');
    expect(loading.text).toBe('$(agent-rollcall-logo) Sessions');
    expect(read.aria).toBe('No active sessions');
  });
});

describe('defuseAutolinks', () => {
  const JOINER = '\u2060';
  const visible = (text: string): string => text.split(JOINER).join('');

  it.each([
    '<https:evil.example>',
    '<HTTPS:evil.example>',
    '<file:/x>',
    '<mailto:x>',
    '<a@b.example>',
  ])('breaks the angle-bracket autolink %s', (input) => {
    const out = defuseAutolinks(input);

    expect(out.startsWith(`<${JOINER}`)).toBe(true);
    expect(out).not.toMatch(/<[a-z]/i);
    expect(visible(out)).toBe(input);
  });

  it('breaks nested angle brackets', () => {
    expect(defuseAutolinks('<<https:x>>')).toBe(`<${JOINER}<${JOINER}https:x>>`);
  });

  it('keeps breaking bare web and mail addresses', () => {
    const out = defuseAutolinks('https://evil.example www.evil.example me@evil.example');

    expect(out).not.toMatch(/:\/\/|www\.|@[a-z]/i);
    expect(visible(out)).toBe('https://evil.example www.evil.example me@evil.example');
  });

  it('leaves ordinary text visually unchanged, with a joiner only after <', () => {
    expect(defuseAutolinks('a < b')).toBe(`a <${JOINER} b`);
    expect(defuseAutolinks('C:\\work\\webshop')).toBe('C:\\work\\webshop');
    expect(defuseAutolinks('Bash: npm run test')).toBe('Bash: npm run test');
  });
});

describe('toTooltip', () => {
  it('passes transcript text as plain text only', () => {
    const model = buildStatus([
      record('a', {
        state: 'yourTurn',
        title: '[x](command:workbench.action.terminal.new)',
        lastOutput: 'see `code` and <b>**bold**</b>\nnext line',
      }),
      record('b', {
        state: 'waitingForYou',
        title: undefined,
        peerName: '<img src=x onerror=alert(1)>',
        stateDetail: '[y](command:workbench.action.terminal.new "t")',
        startedAt: 2,
      }),
    ], strings);

    const calls = capture(model);

    const markdown = calls.markdown.join('');
    expect(markdown).not.toContain('workbench.action.terminal.new');
    expect(markdown).not.toContain('<b>');
    expect(markdown).not.toContain('**');
    expect(markdown).not.toContain('`');
    expect(markdown).not.toContain('<img');
    const text = calls.text.join('');
    expect(text).toContain('[x](command:workbench.action.terminal.new)');
    // A word joiner follows every '<' (see defuseAutolinks); otherwise the text is unchanged.
    expect(text).not.toMatch(/<[a-z]/i);
    const visible = text.split('\u2060').join('');
    expect(visible).toContain('see `code` and <b>**bold**</b> next line');
    expect(visible).toContain('<img src=x onerror=alert(1)>');
    expect(text).toContain('[y](command:workbench.action.terminal.new "t")');
    // The only markdown is the list markers, line breaks and the one link that opens the panel.
    for (const piece of calls.markdown) expect(['- ', '\n', '\n\n', LINK]).toContain(piece);
    expect(calls.markdown.filter((m) => m.includes('command:'))).toEqual([LINK]);
  });

  it('breaks angle-bracket autolinks in titles and excerpts', () => {
    const model = buildStatus([
      record('a', { state: 'yourTurn', title: '<https:evil.example>', lastOutput: 'read <file:/x> or <mailto:x>', startedAt: 1 }),
      record('b', { state: 'waitingForYou', title: '<HTTPS:evil.example>', stateDetail: 'ask <a@b.example>', startedAt: 2 }),
    ], strings);

    const text = capture(model).text.join('');

    expect(text).not.toMatch(/<[a-z]/i);
    expect(text.split('\u2060').join('')).toContain('Your turn · <https:evil.example> · read <file:/x> or <mailto:x>');
  });

  it('breaks bare web addresses and mail addresses so they cannot become links', () => {
    const model = buildStatus([
      record('a', { state: 'yourTurn', lastOutput: 'see https://evil.example/x, www.evil.example and me@evil.example' }),
    ], strings);

    const text = capture(model).text.join('');

    expect(text).not.toMatch(/https?:\/\//i);
    expect(text).not.toMatch(/www\./i);
    expect(text).not.toMatch(/@[a-z0-9]/i);
    expect(text.replace(/\u2060/g, '')).toContain('see https://evil.example/x, www.evil.example and me@evil.example');
  });

  // A long line wraps in the hover: without the markers four sessions read as one paragraph.
  it('writes the sessions as a list, one item each: state, title, excerpt', () => {
    const model = buildStatus([
      record('a', { state: 'yourTurn', lastOutput: 'Done.', startedAt: 1 }),
      record('b', { state: 'waitingForYou', stateDetail: 'input needed', startedAt: 2 }),
      record('c', { state: 'yourTurn', title: undefined, startedAt: 3 }),
    ], strings);

    const calls = capture(model);

    expect(calls.all).toEqual([
      'M:- ', 'T:Waiting for you · webshop b · input needed', 'M:\n',
      'M:- ', 'T:Your turn · webshop a · Done.', 'M:\n',
      'M:- ', 'T:Your turn', 'M:\n',
      'M:\n',
      `M:${LINK}`,
    ]);
  });

  it('starts every item with the state, a word of our own, never with text from a transcript', () => {
    const model = buildStatus([record('a', { state: 'yourTurn', title: '1. not a list', lastOutput: '- nor this' })], strings);

    const calls = capture(model);

    expect(calls.all.slice(0, 3)).toEqual(['M:- ', 'T:Your turn · 1. not a list · - nor this', 'M:\n']);
  });

  it('ends a long list with how many more there are', () => {
    const records = Array.from({ length: 12 }, (_, i) => record(`s${i}`, { state: 'yourTurn', startedAt: i }));

    const calls = capture(buildStatus(records, strings));

    expect(calls.text).toHaveLength(11);
    expect(calls.text[10]).toBe('and 2 more');
    // After the list and a blank line: a line of its own, not an eleventh session.
    expect(calls.all.slice(-5)).toEqual(['M:\n', 'M:\n', 'T:and 2 more', 'M:\n\n', `M:${LINK}`]);
  });

  it('only offers to open the panel when no session is active', () => {
    const calls = capture(buildStatus([record('a', { state: 'idle' })], strings));

    expect(calls.text).toEqual([]);
    expect(calls.markdown).toEqual([LINK]);
  });

  it('uses the Turkish link text', () => {
    const tr = getStrings('tr');

    const calls = capture(buildStatus([], tr), tr);

    expect(calls.markdown).toEqual([`[Oturumlar panelini aç](command:${OPEN_PANEL_COMMAND})`]);
  });
});

describe('closed sessions in the status bar', () => {
  it('neither counts nor lists a session that is not running', () => {
    const model = buildStatus([record('a', { state: 'closed', startedAt: 1 }), record('b', { startedAt: 2 })], strings);

    expect(model.text).toBe('$(agent-rollcall-logo) Sessions: 1');
    expect(model.lines.map((l) => l.title)).toEqual(['webshop b']);
    expect(buildStatus([record('a', { state: 'closed' })], strings).text).toBe('$(agent-rollcall-logo) Sessions');
    expect(buildStatus([record('a', { state: 'closed' })], strings).aria).toBe('No active sessions');
  });
});

describe('the settled wording and closed sessions', () => {
  it('does not wait for a closed session that is still loading', () => {
    const model = buildStatus([record('a', { state: 'closed', loading: true }), record('b', { state: 'idle' })], strings, [], true);

    expect(model.aria).toBe('No active sessions');
  });
});

describe('a question the user has seen and not answered', () => {
  it('is listed after the turns to take and counted among the sessions that need the user', () => {
    const status = buildStatus([
      record('a', { state: 'unanswered', endsWithQuestion: true }),
      record('b', { state: 'working' }),
      record('c', { state: 'yourTurn' }),
      record('d', { state: 'waitingForYou' }),
    ], strings);

    expect(status.lines.map((line) => line.state)).toEqual(['Waiting for you', 'Your turn', 'Unanswered question', 'Working']);
    expect(status.count).toBe(4);
    expect(status.needing).toBe(3);
  });

  it('alone does not count as a session waiting on a prompt', () => {
    expect(buildStatus([record('a', { state: 'unanswered', endsWithQuestion: true })], strings).anyWaiting).toBe(false);
  });
});
