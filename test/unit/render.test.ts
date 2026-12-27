// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewModel, ViewRecord, WebviewMessage } from '../../src/webview/protocol';
import { tokenFigure } from '../../src/webview/card';
import { MAX_CARD_TEXT, renderApp, tickAges, type UiStateStore } from '../../src/webview/render';
import { getStrings } from '../../src/view/strings';

const NOW = 1_800_000_000_000;

const rec = (sessionId: string, over: Partial<ViewRecord> = {}): ViewRecord => ({
  id: `claude-code:${sessionId}`,
  source: 'claude-code',
  sessionId,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  canOpen: false,
  title: `webshop ${sessionId}`,
  ...over,
});

const model = (records: ViewRecord[], over: Partial<ViewModel> = {}): ViewModel => ({
  records,
  viewMode: 'auto',
  now: NOW,
  locale: 'en',
  strings: getStrings('en'),
  previewDelayMs: 350,
  homeFound: true,
  lookedFor: ['Claude Code'],
  loaded: true,
  notices: [],
  ...over,
});

const tokens = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });

let root: HTMLElement;
let posted: WebviewMessage[];
const post = (m: WebviewMessage): void => { posted.push(m); };

beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement('main');
  document.body.append(root);
  posted = [];
});

const cards = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-card]')];
const card = (sessionId: string): HTMLElement => {
  const found = cards().find((c) => c.dataset.id === `claude-code:${sessionId}`);
  if (!found) throw new Error(`no card for ${sessionId}`);
  return found;
};
const text = (el: Element | null): string => el?.textContent ?? '';
/** The texts of the elements that label `el`, in order. */
const labelOf = (el: Element | null): string[] =>
  (el?.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(document.getElementById(id)));
/** The footer items that are shown. */
const footerItems = (el: HTMLElement): HTMLElement[] =>
  [...el.querySelectorAll<HTMLElement>('.footer > *')].filter((item) => !item.hidden);

describe('renderApp', () => {
  it('draws one card per non-idle session in the remembered order', () => {
    const records = [
      rec('c', { state: 'waitingForYou' }),
      rec('i1', { state: 'idle' }),
      rec('a', { state: 'working' }),
      rec('i2', { state: 'idle' }),
      rec('b', { state: 'yourTurn' }),
    ];

    renderApp(root, model(records), post);

    expect(cards().map((c) => c.dataset.id)).toEqual(['claude-code:c', 'claude-code:a', 'claude-code:b']);
  });

  it('collapses idle sessions into one counted line', () => {
    renderApp(root, model([rec('a'), rec('i1', { state: 'idle' }), rec('i2', { state: 'idle' })]), post);
    const toggle = root.querySelector<HTMLButtonElement>('.idle-toggle');
    const list = root.querySelector<HTMLElement>('.idle-list');

    expect(text(toggle)).toContain('2 idle sessions');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(list?.hidden).toBe(true);
  });

  it('expands the idle line to plain rows with title and age, and remembers it', () => {
    const saved: unknown[] = [];
    const ui: UiStateStore = { load: () => undefined, save: (state) => { saved.push(state); } };
    const records = [rec('i1', { state: 'idle', title: 'webshop cart', stateSince: NOW - 3 * 60_000 })];
    renderApp(root, model(records), post, ui);

    root.querySelector<HTMLButtonElement>('.idle-toggle')?.click();
    const rows = [...root.querySelectorAll<HTMLElement>('[data-idle-row]')];

    expect(root.querySelector<HTMLElement>('.idle-list')?.hidden).toBe(false);
    expect(root.querySelector('.idle-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(rows.map((row) => text(row))).toEqual([expect.stringContaining('webshop cart')]);
    expect(text(rows[0])).toContain('3m');
    expect(saved).toEqual([{ idleOpen: true }]);
  });

  it('opens the idle line when the saved state says so', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };

    renderApp(root, model([rec('i1', { state: 'idle' })]), post, ui);

    expect(root.querySelector<HTMLElement>('.idle-list')?.hidden).toBe(false);
  });

  it('names the list the idle line opens, and keeps the line first in tab order', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };
    renderApp(root, model([rec('i1', { state: 'idle' })]), post, ui);
    const toggle = root.querySelector<HTMLButtonElement>('.idle-toggle');
    const list = root.querySelector<HTMLElement>('.idle-list');

    expect(list?.id).toBeTruthy();
    expect(toggle?.getAttribute('aria-controls')).toBe(list?.id);
    // The list is drawn above the line (the strip grows upward), but the line comes first in the document.
    expect(toggle?.nextElementSibling).toBe(list);
  });

  it('says that no session is active when every session is idle', () => {
    renderApp(root, model([rec('i1', { state: 'idle' }), rec('i2', { state: 'idle' })]), post);
    const empty = root.querySelector<HTMLElement>('.empty');

    expect(empty?.hidden).toBe(false);
    expect(text(empty)).toBe('No active sessions.');
    expect(text(root.querySelector('.idle-toggle'))).toContain('2 idle sessions');

    renderApp(root, model([rec('a'), rec('i1', { state: 'idle' })]), post);

    expect(empty?.hidden).toBe(true);
  });

  it('shows the notices above the cards, and nothing when there are none', () => {
    renderApp(root, model([rec('a')], { notices: ['Claude Code 2.1.400 writes something this build does not know.'] }), post);
    const notice = root.querySelector<HTMLElement>('.notice');
    expect(notice?.hidden).toBe(false);
    expect(text(notice)).toBe('Claude Code 2.1.400 writes something this build does not know.');
    expect(notice?.getAttribute('role')).toBe('status');
    const cards = root.querySelector('.cards');
    expect(notice !== null && cards !== null && (notice.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);

    renderApp(root, model([rec('a')]), post);
    expect(root.querySelector<HTMLElement>('.notice')?.hidden).toBe(true);
  });

  it('names what a card waits on and for how long, and offers to stop waiting', () => {
    renderApp(root, model([
      rec('w', { state: 'waitingOnBackground', canStopWaiting: true, waits: [{ label: 'Serve the shop', since: NOW - 2 * 3_600_000 }, { label: 'Watch', since: NOW - 60_000 }] }),
      rec('a', { state: 'waitingOnSubagents', activeSubagents: 1, waits: [{ since: NOW - 60_000 }] }),
    ]), post);
    const dismiss = card('w').querySelector<HTMLButtonElement>('button.dismiss');

    expect(text(card('w').querySelector('.lead-text'))).toBe('Serve the shop +1');
    expect(text(card('w').querySelector('.lead-age'))).toBe('2h');
    expect(dismiss?.hidden).toBe(false);
    expect(dismiss?.getAttribute('aria-label')).toBe("Don't wait for this");
    expect(text(card('a').querySelector('.lead-text'))).toBe('A subagent');
    expect(card('a').querySelector<HTMLButtonElement>('button.dismiss')?.hidden).toBe(true);

    dismiss?.click();
    expect(posted).toEqual([{ type: 'dismiss', id: 'claude-code:w' }]);
  });

  it('says a closed session was interrupted when its turn was cut off, and keeps it removable', () => {
    renderApp(root, model([rec('c', { state: 'closed', interrupted: true })]), post);
    expect(text(card('c').querySelector('.chip-label'))).toBe('Interrupted');
    expect(card('c').dataset.state).toBe('closed');
    expect(card('c').querySelector<HTMLButtonElement>('button.dismiss')?.hidden).toBe(false);
    renderApp(root, model([rec('c', { state: 'closed', interrupted: true })], { strings: getStrings('tr'), locale: 'tr' }), post);
    expect(text(card('c').querySelector('.chip-label'))).toBe('Yarıda kesildi');
  });

  it('draws an interrupted session as a card that can be removed, and still opens on a click', () => {
    const records = [rec('c', { state: 'closed', interrupted: true, stateSince: NOW - 2 * 3_600_000, lastOutput: 'The cart total is fixed.' }), rec('w')];
    renderApp(root, model(records), post);
    const closed = card('c');
    const dismiss = closed.querySelector<HTMLButtonElement>('button.dismiss');

    expect(closed.dataset.state).toBe('closed');
    expect(text(closed.querySelector('.chip-label'))).toBe('Interrupted');
    expect(text(closed.querySelector('.age'))).toBe('2h');
    expect(text(closed.querySelector('.output-text'))).toBe('The cart total is fixed.');
    expect(dismiss?.hidden).toBe(false);
    expect(dismiss?.getAttribute('aria-label')).toBe('Remove this card');
    expect(card('w').querySelector<HTMLButtonElement>('button.dismiss')?.hidden).toBe(true);
    // It is a card: the view is not empty.
    expect(root.querySelector<HTMLElement>('.empty')?.hidden).toBe(true);

    dismiss?.click();
    expect(posted).toEqual([{ type: 'dismiss', id: 'claude-code:c' }]);

    closed.click();
    expect(posted.at(-1)).toEqual({ type: 'open', id: 'claude-code:c' });
  });

  it('moves the focus to the next card when a closed card is removed from the keyboard', () => {
    renderApp(root, model([rec('c', { state: 'closed', interrupted: true }), rec('w')]), post);
    const dismiss = card('c').querySelector<HTMLButtonElement>('button.dismiss');
    dismiss?.focus();

    dismiss?.click();

    expect(document.activeElement).toBe(card('w'));
  });

  it('keeps the focus on the card when its remove control goes away under it', () => {
    renderApp(root, model([rec('c', { state: 'closed', interrupted: true })]), post);
    card('c').querySelector<HTMLButtonElement>('button.dismiss')?.focus();

    renderApp(root, model([rec('c', { state: 'working' })]), post);

    expect(document.activeElement).toBe(card('c'));
  });

  it('hides the remove control again when a closed session runs', () => {
    renderApp(root, model([rec('c', { state: 'closed', interrupted: true })]), post);
    renderApp(root, model([rec('c', { state: 'working' })]), post);

    expect(card('c').querySelector<HTMLButtonElement>('button.dismiss')?.hidden).toBe(true);
  });

  it('shows no idle line without idle sessions', () => {
    renderApp(root, model([rec('a')]), post);

    expect(root.querySelector<HTMLElement>('.idle')?.hidden).toBe(true);
  });

  it('shows state as text, with the question and subagent suffixes', () => {
    const records = [
      rec('q', { state: 'yourTurn', endsWithQuestion: true }),
      rec('w', { state: 'working', activeSubagents: 2 }),
      rec('s', { state: 'waitingOnSubagents', activeSubagents: 3 }),
      rec('t', { state: 'yourTurn', endsWithQuestion: false }),
      rec('b', { state: 'waitingOnBackground' }),
      rec('x', { state: 'working', endsWithQuestion: true }),
    ];

    renderApp(root, model(records), post);
    const chip = (id: string): string => text(card(id).querySelector('.chip-label'));

    expect(chip('q')).toBe('Your turn · question');
    expect(chip('w')).toBe('Working · 2 subagents');
    expect(chip('s')).toBe('Waiting on subagents · 3');
    expect(chip('t')).toBe('Your turn');
    expect(chip('b')).toBe('Waiting on background work');
    expect(chip('x')).toBe('Working');
  });

  it('gives every state a shaped marker next to its text', () => {
    renderApp(root, model([rec('a', { state: 'waitingForYou' })]), post);
    const marker = card('a').querySelector('.chip .marker');

    expect(marker).not.toBeNull();
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    expect(card('a').dataset.state).toBe('waitingForYou');
  });

  it('shows how long the session has been in its state, and keeps the age ticking', () => {
    renderApp(root, model([rec('a', { stateSince: NOW - 12_000 }), rec('b')]), post);

    expect(text(card('a').querySelector('.age'))).toBe('12s');
    expect(card('b').querySelector<HTMLElement>('.age')?.hidden).toBe(true);

    tickAges(root, NOW + 3 * 60_000, 'en');

    expect(text(card('a').querySelector('.age'))).toBe('3m');
  });

  it('shows progress only when it is known', () => {
    const progress = { done: 4, total: 9, current: 'Write the parser', items: [] };
    renderApp(root, model([rec('p', { progress }), rec('n')]), post);
    const shown = card('p').querySelector<HTMLElement>('.progress');
    const bar = shown?.querySelector('progress');

    expect(shown?.hidden).toBe(false);
    expect(text(shown)).toContain('4/9');
    expect(text(shown)).toContain('Write the parser');
    expect(bar?.getAttribute('max')).toBe('9');
    expect(bar?.getAttribute('value')).toBe('4');
    expect(card('n').querySelector<HTMLElement>('.progress')?.hidden).toBe(true);
    expect(text(card('n'))).not.toContain('/');
  });

  it('keeps model, effort and tokens on the card', () => {
    const record = rec('a', {
      peerName: 'webshop-98',
      branch: 'feature/order-form',
      model: 'claude-x',
      effort: 'high',
      tokens: { main: { input: 1_000_000, output: 500_000, cacheRead: 400_000, cacheWrite: 100_000 }, subagents: tokens(400_000) },
    });

    renderApp(root, model([record]), post);
    const footer = text(card('a').querySelector('.footer'));

    expect(footer).toContain('feature/order-form');
    expect(card('a').querySelector('[data-field="branch"]')?.getAttribute('title')).toBe('feature/order-form');
    expect(card('a').querySelector('[data-field="model"]')?.getAttribute('title')).toBe('claude-x');
    expect(footer).toContain('x · high');
    expect(footer).not.toContain('claude-');
    expect(footer).toContain('2.4M');
  });

  it('leaves the peer name and its copy control to the preview', () => {
    renderApp(root, model([rec('a', { peerName: 'webshop-98', branch: 'develop' })]), post);

    expect(text(card('a'))).not.toContain('webshop-98');
    // The only control a card has is the one that removes a closed card, and it is hidden here.
    expect([...card('a').querySelectorAll('button')].filter((b) => !b.hidden)).toEqual([]);
    expect(card('a').querySelector('.copy')).toBeNull();
    expect(card('a').querySelector('[data-field="peer"]')).toBeNull();
  });

  it('shows the main total with a plus while the subagents are not counted', () => {
    renderApp(root, model([rec('a', { tokens: { main: tokens(2_000_000) } })]), post);
    const figure = card('a').querySelector<HTMLElement>('[data-field="tokens"]');

    expect(text(figure)).toBe('2M+');
    expect(figure?.title).toBe('Subagents not counted yet');
    expect(figure?.getAttribute('aria-label')).toContain('Subagents not counted yet');
  });

  it('leaves unknown footer fields out', () => {
    renderApp(root, model([rec('a', { effort: 'high' }), rec('b', { title: undefined })]), post);

    expect(footerItems(card('b'))).toEqual([]);
    expect(footerItems(card('a')).map((item) => text(item))).toEqual(['high']);
    expect(text(root)).not.toContain('undefined');
    expect(text(root)).not.toContain('NaN');
    expect(text(card('b').querySelector('.title'))).toBe('unknown');
  });

  it('shows a loading session quietly, without a token figure', () => {
    const record = rec('a', { state: 'working', loading: true, lastOutput: 'old text', tokens: { main: tokens(5_000) } });

    renderApp(root, model([record]), post);

    expect(text(card('a').querySelector('.chip-label'))).toBe('Working');
    expect(text(card('a').querySelector('.output'))).toBe('Loading…');
    expect(card('a').querySelector('.output')?.classList.contains('quiet')).toBe(true);
    expect(text(card('a'))).not.toContain('old text');
    expect(card('a').querySelector<HTMLElement>('[data-field="tokens"]')?.hidden).toBe(true);
  });

  it('leads with what the session waits for or is doing', () => {
    const records = [
      rec('w', { state: 'waitingForYou', stateDetail: 'input needed · Bash: npm run test', lastOutput: 'Running the tests.' }),
      rec('r', { state: 'working', activity: 'Bash: npm run build', lastOutput: 'Building.' }),
      rec('t', { state: 'yourTurn', activity: 'Read: cart.ts', stateDetail: 'ignored', lastOutput: 'Done.' }),
    ];

    renderApp(root, model(records), post);

    expect(text(card('w').querySelector('.lead'))).toBe('input needed · Bash: npm run test');
    expect(text(card('w').querySelector('.output'))).toBe('Running the tests.');
    expect(text(card('r').querySelector('.lead'))).toBe('Bash: npm run build');
    expect(card('t').querySelector<HTMLElement>('.lead')?.hidden).toBe(true);
    expect(text(card('t'))).not.toContain('Read: cart.ts');
  });

  it('renders hostile output as text', () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>';

    renderApp(root, model([rec('a', { lastOutput: hostile, title: hostile, peerName: hostile, branch: hostile })]), post);

    expect(root.querySelector('img, script')).toBeNull();
    expect(root.textContent).toContain('<script>alert(2)</script>');
  });

  it('bounds very long output on the card', () => {
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: 'x'.repeat(100_000) })]), post);

    expect(text(card('a').querySelector('.output')).length).toBeLessThanOrEqual(MAX_CARD_TEXT + 1);
  });

  it('anchors the message text at its end, below the lead line', () => {
    renderApp(root, model([rec('a', { state: 'waitingForYou', stateDetail: 'input needed', lastOutput: 'Shall I go on?' })]), post);
    const body = card('a').querySelector<HTMLElement>('.body');
    const output = body?.querySelector<HTMLElement>(':scope > .output');
    const inner = output?.querySelector<HTMLElement>(':scope > .output-text');
    const lead = body?.querySelector<HTMLElement>(':scope > .lead');

    expect(output?.classList.contains('tail')).toBe(true);
    expect(inner?.textContent).toBe('Shall I go on?');
    expect(output?.textContent).toBe(inner?.textContent);
    expect(lead?.textContent).toBe('input needed');
    expect(output?.contains(lead ?? null)).toBe(false);
  });

  it('marks a message cut to the card length at its start and keeps its end', () => {
    const long = 'x'.repeat(5_000) + ' Shall I go on?';

    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: long })]), post);
    const shown = text(card('a').querySelector('.output-text'));

    expect(shown.startsWith('…')).toBe(true);
    expect(shown.endsWith('Shall I go on?')).toBe(true);
  });

  it('writes no inline style into the markup', () => {
    const progress = { done: 1, total: 3, items: [] };

    renderApp(root, model([rec('a', { progress }), rec('i', { state: 'idle' })]), post);

    expect(root.querySelectorAll('[style]')).toHaveLength(0);
  });

  it('makes every card a focusable group named by its state, title and tool, with readable content', () => {
    renderApp(root, model([rec('a', { state: 'yourTurn', title: 'webshop checkout', lastOutput: 'Done.', model: 'claude-x' })]), post);
    const el = card('a');
    const names = (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(document.getElementById(id)));

    expect(el.getAttribute('role')).toBe('group');
    expect(el.getAttribute('tabindex')).toBe('0');
    expect(el.hasAttribute('aria-label')).toBe(false);
    expect(names).toEqual(['Your turn', 'webshop checkout', 'Claude Code']);
    // Only the marker and the bar (which repeats the 'done/total' text) are hidden from assistive
    // technology; the message, footer and tokens are read.
    expect([...el.querySelectorAll('[aria-hidden="true"]')].map((node) => node.className)).toEqual(['marker', 'progress-bar']);
  });

  it('gives each card label ids of its own that survive updates and never carry record text', () => {
    const hostileId = 'claude-code:"><b id=x';
    renderApp(root, model([rec('a'), rec('b'), { ...rec('h'), id: hostileId }]), post);
    const labelled = cards().map((c) => c.getAttribute('aria-labelledby') ?? '');
    const ids = labelled.flatMap((value) => value.split(' '));

    renderApp(root, model([rec('a', { title: 'webshop renamed' }), rec('b'), { ...rec('h'), id: hostileId }]), post);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[a-z0-9-]+$/.test(id))).toBe(true);
    expect(cards().map((c) => c.getAttribute('aria-labelledby'))).toEqual(labelled);
  });

  it('opens on a click anywhere on the card that is not a control, and leaves Space alone', () => {
    renderApp(root, model([rec('a', { lastOutput: 'Done.', branch: 'develop' })]), post);

    card('a').querySelector<HTMLElement>('.output-text')?.click();
    card('a').querySelector<HTMLElement>('.branch')?.click();
    card('a').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));

    expect(posted).toEqual([{ type: 'open', id: 'claude-code:a' }, { type: 'open', id: 'claude-code:a' }]);
  });

  it('posts open on click and on Enter', () => {
    renderApp(root, model([rec('a')]), post);

    card('a').click();
    card('a').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    card('a').dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));

    expect(posted).toEqual([{ type: 'open', id: 'claude-code:a' }, { type: 'open', id: 'claude-code:a' }]);
  });

  it('shows the empty states', () => {
    renderApp(root, model([]), post);

    expect(text(root.querySelector('.empty'))).toBe('No live sessions.');
    expect(cards()).toEqual([]);

    renderApp(root, model([], { homeFound: false }), post);

    expect(text(root.querySelector('.empty'))).toBe('Claude Code data was not found on this machine.');

    renderApp(root, model([rec('a')]), post);

    expect(root.querySelector<HTMLElement>('.empty')?.hidden).toBe(true);
  });

  it('names the tool whose data was not found', () => {
    renderApp(root, model([], { homeFound: false, lookedFor: ['Claude Code'] }), post);

    expect(text(root.querySelector('.empty'))).toBe('Claude Code data was not found on this machine.');
  });

  it('joins several tools with "or" in the reader\'s language', () => {
    renderApp(root, model([], { homeFound: false, lookedFor: ['Claude Code', 'Codex'] }), post);

    expect(text(root.querySelector('.empty'))).toBe('Claude Code or Codex data was not found on this machine.');

    renderApp(root, model([], { homeFound: false, lookedFor: ['Claude Code', 'Codex'], locale: 'tr', strings: getStrings('tr') }), post);

    expect(text(root.querySelector('.empty'))).toBe('Bu makinede Claude Code veya Codex verisi bulunamadı.');
  });

  it('joins the names in the language of the strings, not the raw locale', () => {
    renderApp(root, model([], { homeFound: false, lookedFor: ['Claude Code', 'Codex'], locale: 'de', strings: getStrings('de') }), post);

    expect(text(root.querySelector('.empty'))).toBe('Claude Code or Codex data was not found on this machine.');
  });

  it('says that every tool is switched off', () => {
    // With no tool there is no data folder either: the line says why, not that data is missing.
    renderApp(root, model([], { homeFound: false, lookedFor: [] }), post);

    expect(text(root.querySelector('.empty'))).toBe(getStrings('en')['empty.noTools']);
  });

  it('uses the singular for one idle session', () => {
    renderApp(root, model([rec('i', { state: 'idle' })]), post);

    expect(text(root.querySelector('.idle-toggle'))).toContain('1 idle session');
    expect(text(root.querySelector('.idle-toggle'))).not.toContain('1 idle sessions');
  });

  it('uses the singular for one subagent', () => {
    renderApp(root, model([rec('w', { state: 'working', activeSubagents: 1 })]), post);

    expect(text(card('w').querySelector('.chip-label'))).toBe('Working · 1 subagent');
  });

  it('shows only a quiet loading line until the sessions are first read', () => {
    renderApp(root, model([rec('a'), rec('i', { state: 'idle' })], { loaded: false }), post);
    const empty = root.querySelector<HTMLElement>('.empty');

    expect(text(empty)).toBe('Loading…');
    expect(empty?.classList.contains('quiet')).toBe(true);
    expect(cards()).toEqual([]);
    expect(root.querySelector<HTMLElement>('.idle')?.hidden).toBe(true);

    renderApp(root, model([], { loaded: false }), post);

    expect(text(root.querySelector('.empty'))).toBe('Loading…');
    expect(text(root)).not.toContain('No live sessions.');

    renderApp(root, model([rec('a')]), post);

    expect(root.querySelector<HTMLElement>('.empty')?.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>('.empty')?.classList.contains('quiet')).toBe(false);
    expect(cards()).toHaveLength(1);
  });

  it('names an idle row by its title and tool as a focusable group', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };
    renderApp(root, model([rec('i', { state: 'idle', title: 'webshop cart' })]), post, ui);
    const row = root.querySelector<HTMLElement>('[data-idle-row]');
    const names = (row?.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(document.getElementById(id)));

    row?.click();

    expect(row?.getAttribute('role')).toBe('group');
    expect(row?.getAttribute('tabindex')).toBe('0');
    expect(names).toEqual(['webshop cart', 'Claude Code']);
    expect(posted).toEqual([{ type: 'open', id: 'claude-code:i' }]);
  });

  it('puts the view mode on the view for the stylesheet', () => {
    renderApp(root, model([rec('a')], { viewMode: 'rows' }), post);

    expect(root.querySelector<HTMLElement>('.view')?.dataset.mode).toBe('rows');

    renderApp(root, model([rec('a')], { viewMode: 'cards' }), post);

    expect(root.querySelector<HTMLElement>('.view')?.dataset.mode).toBe('cards');
  });

  it('uses the strings of the model', () => {
    renderApp(root, model([rec('a', { state: 'yourTurn', endsWithQuestion: true })], { locale: 'tr', strings: getStrings('tr') }), post);

    expect(text(card('a').querySelector('.chip-label'))).toBe('Sıra sizde · soru');
  });
});

describe('renderApp updates in place', () => {
  it('keeps the node and the focus of a card whose text changes', () => {
    renderApp(root, model([rec('a', { lastOutput: 'first' }), rec('b')]), post);
    const before = card('a');
    before.focus();

    renderApp(root, model([rec('a', { lastOutput: 'second', state: 'yourTurn' }), rec('b')]), post);

    expect(card('a')).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(text(before.querySelector('.output'))).toBe('second');
    expect(text(before.querySelector('.chip-label'))).toBe('Your turn');
  });

  it('removes the node of a session that is gone', () => {
    renderApp(root, model([rec('a'), rec('b')]), post);
    const gone = card('b');

    renderApp(root, model([rec('a')]), post);

    expect(gone.isConnected).toBe(false);
    expect(cards().map((c) => c.dataset.id)).toEqual(['claude-code:a']);
  });

  it('moves nodes when the order changes, and keeps the focus', () => {
    renderApp(root, model([rec('a'), rec('b'), rec('c')]), post);
    const [a, b, c] = cards();
    b?.focus();

    renderApp(root, model([rec('c'), rec('a'), rec('b')]), post);

    expect(cards()).toEqual([c, a, b]);
    expect(document.activeElement).toBe(b);
  });

  it('moves a session between the cards and the idle rows', () => {
    renderApp(root, model([rec('a'), rec('b')]), post);

    renderApp(root, model([rec('a', { state: 'idle' }), rec('b')]), post);

    expect(cards().map((c) => c.dataset.id)).toEqual(['claude-code:b']);
    expect([...root.querySelectorAll<HTMLElement>('[data-idle-row]')].map((r) => r.dataset.id)).toEqual(['claude-code:a']);
  });

  it('keeps one listener per card across updates', () => {
    const spy = vi.fn(post);
    renderApp(root, model([rec('a')]), spy);
    renderApp(root, model([rec('a', { title: 'webshop renamed' })]), spy);
    renderApp(root, model([rec('a', { title: 'webshop renamed again' })]), spy);

    card('a').click();

    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('the tool of a card', () => {
  /** A session of `source`, keyed by that source as the host keys it. */
  const of = (source: string, sessionId: string, over: Partial<ViewRecord> = {}): ViewRecord =>
    rec(sessionId, { id: `${source}:${sessionId}`, source, ...over });
  const cardOf = (id: string): HTMLElement => {
    const found = cards().find((c) => c.dataset.id === id);
    if (!found) throw new Error(`no card for ${id}`);
    return found;
  };

  it('draws the tool\'s logo in its colour beside the age, named for assistive technology', () => {
    renderApp(root, model([rec('a', { stateSince: NOW - 12_000 })]), post);
    const logo = card('a').querySelector('.corner svg.tool-logo');

    expect(logo?.getAttribute('aria-label')).toBe('Claude Code');
    expect(logo?.getAttribute('role')).toBe('img');
    expect(logo?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(text(logo?.querySelector('title') ?? null)).toBe('Claude Code');
    expect(logo?.querySelectorAll('path')).toHaveLength(1);
    expect(logo?.querySelector('path')?.getAttribute('fill')).toBe('#D97757');
    expect(logo?.nextElementSibling?.classList.contains('age')).toBe(true);
  });

  it('draws a Codex card with the Codex logo', () => {
    renderApp(root, model([of('codex', 'x')]), post);
    const logo = cardOf('codex:x').querySelector('.corner svg.tool-logo');

    expect(logo?.getAttribute('aria-label')).toBe('Codex');
    expect(text(logo?.querySelector('title') ?? null)).toBe('Codex');
    expect(logo?.querySelector('path')?.getAttribute('fill')).toBe('#19C39C');
  });

  it('keeps the same logo element across updates', () => {
    renderApp(root, model([rec('a')]), post);
    const logo = card('a').querySelector('.tool-logo');

    renderApp(root, model([rec('a', { state: 'yourTurn', title: 'webshop renamed' })]), post);

    expect(logo).not.toBeNull();
    expect(card('a').querySelectorAll('.tool-logo')).toHaveLength(1);
    expect(card('a').querySelector('.tool-logo')).toBe(logo);
  });

  it('draws a card of an unknown tool without a logo', () => {
    expect(() => renderApp(root, model([of('other', 'u', { stateSince: NOW - 12_000 })]), post)).not.toThrow();

    expect(cardOf('other:u').querySelector('.tool-logo')).toBeNull();
    expect(text(cardOf('other:u').querySelector('.age'))).toBe('12s');
  });

  it('shows the logo on an idle row', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };
    renderApp(root, model([rec('i1', { state: 'idle', stateSince: NOW - 60_000 }), of('codex', 'i2', { state: 'idle' })]), post, ui);
    const rows = [...root.querySelectorAll<HTMLElement>('[data-idle-row]')];

    expect(rows.map((row) => row.querySelector('.tool-logo')?.getAttribute('aria-label'))).toEqual(['Claude Code', 'Codex']);
    expect(rows[0]?.querySelector('.tool-logo')?.nextElementSibling?.classList.contains('age')).toBe(true);
  });

  it('names the tool in the label of a card and of an idle row, after the title', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };
    renderApp(root, model([of('codex', 'x', { title: 'webshop cart' }), of('codex', 'i', { state: 'idle', title: 'webshop docs' })]), post, ui);
    const row = root.querySelector<HTMLElement>('[data-idle-row]');

    expect(labelOf(cardOf('codex:x'))).toEqual(['Working', 'webshop cart', 'Codex']);
    expect(labelOf(row)).toEqual(['webshop docs', 'Codex']);
  });

  it('leaves the label of an unknown tool\'s card and idle row as state and title', () => {
    const ui: UiStateStore = { load: () => ({ idleOpen: true }), save: () => {} };
    renderApp(root, model([of('other', 'u', { title: 'webshop cart' }), of('other', 'i', { state: 'idle', title: 'webshop docs' })]), post, ui);
    const row = root.querySelector<HTMLElement>('[data-idle-row]');

    expect(labelOf(cardOf('other:u'))).toEqual(['Working', 'webshop cart']);
    expect(labelOf(row)).toEqual(['webshop docs']);
  });

  it('shows the whole token figure for a tool without subagents', () => {
    const record = of('codex', 'x', { tokens: { main: tokens(2_000_000) } });
    renderApp(root, model([record]), post);
    const figure = cardOf('codex:x').querySelector<HTMLElement>('[data-field="tokens"]');

    expect(text(figure)).toBe('2M');
    expect(figure?.hasAttribute('title')).toBe(false);
    expect(figure?.hasAttribute('aria-label')).toBe(false);
    expect(tokenFigure(record, 'en')).toEqual({ text: '2M', partial: false });
  });

  it('still marks a Claude Code figure as partial until its subagents are counted', () => {
    const uncounted = rec('a', { tokens: { main: tokens(2_000_000) } });
    const counted = rec('a', { tokens: { main: tokens(2_000_000), subagents: tokens(500_000) } });

    expect(tokenFigure(uncounted, 'en')).toEqual({ text: '2M+', partial: true });
    expect(tokenFigure(counted, 'en')).toEqual({ text: '2.5M', partial: false });
  });
});

describe('background commands on a card', () => {
  const jobsLine = (sessionId: string): HTMLElement | null => card(sessionId).querySelector<HTMLElement>('.jobs');

  it('counts them by state, a failure first, and names every state in words', () => {
    renderApp(root, model([rec('a', { jobs: [
      { status: 'done', label: 'Lint', startedAt: NOW - 90_000, endedAt: NOW - 60_000 },
      { status: 'running', label: 'Build the shop', startedAt: NOW - 30_000 },
      { status: 'failed', label: 'Run the tests', startedAt: NOW - 50_000, endedAt: NOW - 5_000 },
      { status: 'running', startedAt: NOW - 10_000 },
      { status: 'stopped', label: 'Watch the logs', startedAt: NOW - 50_000, endedAt: NOW - 4_000 },
    ] })]), post);

    expect(text(jobsLine('a'))).toBe('Background: 1 failed · 2 running · 1 stopped · 1 done');
    expect(jobsLine('a')?.hidden).toBe(false);
    expect([...(jobsLine('a')?.querySelectorAll('[data-status]') ?? [])].map((el) => el.getAttribute('data-status')))
      .toEqual(['failed', 'running', 'stopped', 'done']);
  });

  it('shows no line for a session without background commands, and takes it away when they are gone', () => {
    renderApp(root, model([rec('a'), rec('b', { jobs: [{ status: 'running', startedAt: NOW - 1000 }] })]), post);
    expect(jobsLine('a')?.hidden).toBe(true);
    expect(jobsLine('b')?.hidden).toBe(false);

    renderApp(root, model([rec('a'), rec('b', { jobs: [] })]), post);

    expect(jobsLine('b')?.hidden).toBe(true);
  });

  it('keeps the card body in view for the line alone', () => {
    renderApp(root, model([rec('a', { state: 'waitingOnBackground', jobs: [{ status: 'running', startedAt: NOW - 1000 }] })]), post);

    expect(card('a').querySelector<HTMLElement>('.body')?.hidden).toBe(false);
  });

  it('follows a change of state without redrawing the card', () => {
    renderApp(root, model([rec('a', { jobs: [{ status: 'running', label: 'Build the shop', startedAt: NOW - 1000 }] })]), post);
    const before = card('a');

    renderApp(root, model([rec('a', { jobs: [{ status: 'failed', label: 'Build the shop', startedAt: NOW - 1000, endedAt: NOW }] })]), post);

    expect(card('a')).toBe(before);
    expect(text(jobsLine('a'))).toBe('Background: 1 failed');
  });

  it('says it in Turkish', () => {
    renderApp(root, model([rec('a', { jobs: [
      { status: 'running', startedAt: NOW - 1000 }, { status: 'failed', startedAt: NOW - 1000, endedAt: NOW },
      { status: 'done', startedAt: NOW - 1000, endedAt: NOW }, { status: 'stopped', startedAt: NOW - 1000, endedAt: NOW },
    ] })], { locale: 'tr', strings: getStrings('tr') }), post);

    expect(text(jobsLine('a'))).toBe('Arka plan: 1 hata verdi · 1 çalışıyor · 1 durduruldu · 1 bitti');
  });

  it('ignores a list or an entry that is not what it should be', () => {
    const odd = [{ status: 'exploded' }, null, { status: 'running' }] as unknown as ViewRecord['jobs'];
    renderApp(root, model([rec('a', { jobs: odd }), rec('b', { jobs: 'many' as unknown as ViewRecord['jobs'] })]), post);

    expect(text(jobsLine('a'))).toBe('Background: 1 running');
    expect(jobsLine('b')?.hidden).toBe(true);
  });
});

describe('a question the user has seen and not answered', () => {
  it('keeps its card, with a control that moves it to the idle sessions', () => {
    renderApp(root, model([rec('q', { state: 'unanswered', endsWithQuestion: true, lastOutput: 'Shall I also update the docs?' }), rec('w')]), post);
    const asked = card('q');
    const setAside = asked.querySelector<HTMLButtonElement>('button.dismiss');

    expect(asked.dataset.state).toBe('unanswered');
    expect(text(asked.querySelector('.chip-label'))).toBe('Unanswered question');
    expect(text(asked.querySelector('.output-text'))).toBe('Shall I also update the docs?');
    expect(setAside?.hidden).toBe(false);
    expect(setAside?.getAttribute('aria-label')).toBe('Move to idle');
    expect(setAside?.getAttribute('title')).toBe('Move to idle');

    setAside?.click();
    expect(posted).toEqual([{ type: 'dismiss', id: 'claude-code:q' }]);
  });

  it('names the control by what it does on each kind of card', () => {
    renderApp(root, model([rec('q', { state: 'unanswered', endsWithQuestion: true })]), post);
    renderApp(root, model([rec('q', { state: 'closed', interrupted: true })]), post);

    expect(card('q').querySelector('button.dismiss')?.getAttribute('aria-label')).toBe('Remove this card');
  });

  it('hides the control once the question is answered', () => {
    renderApp(root, model([rec('q', { state: 'unanswered', endsWithQuestion: true })]), post);
    renderApp(root, model([rec('q', { state: 'working' })]), post);

    expect(card('q').querySelector<HTMLButtonElement>('button.dismiss')?.hidden).toBe(true);
  });

  it('marks the card of the session this window has open, in words for assistive technology, and stops', () => {
    renderApp(root, model([rec('a', { here: true }), rec('b')]), post);
    const mark = (id: string): HTMLElement | null => card(id).querySelector<HTMLElement>('.here');

    expect(text(mark('a'))).toBe('Open here');
    expect(mark('a')?.hidden).toBe(false);
    expect(card('a').classList.contains('open-here')).toBe(true);
    expect(text(document.getElementById(card('a').getAttribute('aria-describedby') ?? ''))).toBe('Open here');
    expect(mark('b')?.hidden).toBe(true);
    expect(text(mark('b'))).toBe('');
    expect(card('b').hasAttribute('aria-describedby')).toBe(false);

    renderApp(root, model([rec('a'), rec('b', { here: true })]), post);
    expect(mark('a')?.hidden).toBe(true);
    expect(card('a').classList.contains('open-here')).toBe(false);
    expect(card('a').hasAttribute('aria-describedby')).toBe(false);
    expect(text(mark('b'))).toBe('Open here');
  });

  it('marks an idle row too, and says it on the folded idle line that hides the row', () => {
    renderApp(root, model([rec('a'), rec('i1', { state: 'idle', here: true }), rec('i2', { state: 'idle' })], { strings: getStrings('tr') }), post);
    const toggle = root.querySelector<HTMLElement>('.idle-toggle');
    const rows = [...root.querySelectorAll<HTMLElement>('.idle-row')];

    expect(text(toggle?.querySelector('.here') ?? null)).toBe('Burada açık');
    expect(rows.map((row) => text(row.querySelector('.here')))).toEqual(['Burada açık', '']);
    expect(rows.map((row) => row.querySelector<HTMLElement>('.here')?.hidden)).toEqual([false, true]);
    expect(rows.map((row) => row.classList.contains('open-here'))).toEqual([true, false]);

    renderApp(root, model([rec('a', { here: true }), rec('i1', { state: 'idle' }), rec('i2', { state: 'idle' })]), post);
    expect(toggle?.querySelector<HTMLElement>('.here')?.hidden).toBe(true);
  });
});

describe('the message on a card, fitted to its lines', () => {
  /** A card window 30 characters wide and three lines of 14 px high; `display` is the window's layout. */
  function layout(display = 'flex'): void {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('output') ? 240 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('output-text') ? Math.ceil((this.textContent ?? '').length / 30) * 14 : 0;
    });
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element) =>
      ({ display: element.classList.contains('output') ? display : 'block', maxHeight: '42px' }) as CSSStyleDeclaration);
  }
  afterEach(() => vi.restoreAllMocks());

  const message = 'I read every file in the cart folder first. Two bugs were fixed in the tax code. The tests pass. Shall I merge?';

  it('shows the last sentences that fit, from the start of one', () => {
    layout();
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: message })]), post);
    const output = card('a').querySelector('.output');

    expect(text(output)).toBe('Two bugs were fixed in the tax code. The tests pass. Shall I merge?');
    expect(output?.classList.contains('head')).toBe(false);
  });

  it('shows a last sentence longer than the card from its start, to be cut at its end', () => {
    layout();
    const long = `This last sentence names ${'every changed file and '.repeat(5)}nothing else.`;
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: `Done. ${long}` })]), post);
    const output = card('a').querySelector('.output');

    expect(text(output)).toBe(long);
    expect(output?.classList.contains('head')).toBe(true);
  });

  it('shows the last sentence on the one line of the rows layout', () => {
    layout('inline');
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: message })], { viewMode: 'rows' }), post);

    expect(text(card('a').querySelector('.output'))).toBe('Shall I merge?');
  });

  it('fits a new message, and leaves the loading text as it is', () => {
    layout();
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: message })]), post);
    renderApp(root, model([rec('a', { state: 'yourTurn', lastOutput: 'Merged. Anything else?' })]), post);
    expect(text(card('a').querySelector('.output'))).toBe('Merged. Anything else?');
    renderApp(root, model([rec('a', { state: 'working', loading: true, lastOutput: message })]), post);
    expect(text(card('a').querySelector('.output'))).toBe(getStrings('en')['card.loading']);
    expect(card('a').querySelector('.output')?.classList.contains('head')).toBe(false);
  });
});

describe('the line about other windows', () => {
  const line = (): HTMLElement | null => root.querySelector<HTMLElement>('.others');
  const button = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('.others-toggle')!;
  const words = (): string => text(root.querySelector('.others-text'));
  const draw = (records: ViewRecord[], over: Partial<ViewModel> = {}): void => renderApp(root, model(records, over), post);
  const others = (over: Partial<NonNullable<ViewModel['others']>> = {}) => ({ count: 6, needsYou: 1, shown: false, ...over });

  it('is not there when no other window has a session', () => {
    draw([rec('a')]);
    expect(line()?.hidden).toBe(true);
  });

  it('counts the other windows\' sessions and those that need you, and asks to show them', () => {
    draw([rec('a')], { others: others() });

    expect(line()?.hidden).toBe(false);
    expect(words()).toBe('6 sessions in other windows · 1 needs you');
    expect(button().textContent).toBe('Show');
    button().click();
    expect(posted).toEqual([{ type: 'showOthers', value: true }]);
  });

  it('leaves the second part out when nobody there needs you, and says one in the singular', () => {
    draw([rec('a')], { others: others({ count: 1, needsYou: 0 }) });
    expect(words()).toBe('1 session in another window');
  });

  it('asks to go back while they are shown, in the same button', () => {
    draw([rec('a')], { others: others() });
    const before = button();
    before.focus();

    draw([rec('a'), rec('b')], { others: others({ shown: true }) });

    expect(button()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(words()).toBe('Showing the sessions of every window');
    expect(button().textContent).toBe('This window only');
    button().click();
    expect(posted).toEqual([{ type: 'showOthers', value: false }]);
  });

  it('stands in the foot with the idle line, which stays in view below the cards', () => {
    draw([rec('a'), rec('i', { state: 'idle' })], { others: others() });
    const foot = root.querySelector<HTMLElement>('.foot')!;
    expect(foot.previousElementSibling?.classList.contains('cards')).toBe(true);
    expect([...foot.children].map((c) => c.classList[0])).toEqual(['others', 'closed', 'idle']);
    expect(foot.hidden).toBe(false);
  });

  it('leaves no empty foot when there is neither', () => {
    draw([rec('a')]);
    expect(root.querySelector<HTMLElement>('.foot')?.hidden).toBe(true);
  });

  it('waits for the first read', () => {
    draw([], { others: others(), loaded: false });
    expect(line()?.hidden).toBe(true);
  });

  it('says this window has no session, whatever was found on the machine', () => {
    draw([], { others: others(), homeFound: false });
    expect(text(root.querySelector('.empty'))).toBe('No live sessions in this window.');
    expect(line()?.hidden).toBe(false);
  });
});

describe('other windows\' sessions, grouped', () => {
  const groups = [
    { key: '/w/pas', folder: 'pas', repo: 'identity', ids: ['claude-code:b', 'claude-code:c', 'claude-code:j'] },
    { key: '/w/shop', folder: 'shop', ids: ['claude-code:d'] },
  ];
  const records = [rec('b'), rec('a'), rec('d'), rec('c'), rec('i', { state: 'idle' }), rec('j', { state: 'idle' })];
  const draw = (shown = true): void => renderApp(root, model(records, {
    others: { count: 4, needsYou: 0, shown, ...(shown ? { groups } : {}) },
  }), post);
  /** The card list as words: a heading's text in brackets, a card's session id. */
  const listed = (container: string): string[] => [...root.querySelector(container)!.children].map((child) => {
    const el = child as HTMLElement;
    return el.classList.contains('group') ? `[${[...el.querySelectorAll('.group-name, .group-count')]
      .filter((part) => !part.parentElement!.hidden).map((part) => part.textContent).join(' ')}]` : el.dataset.id!.split(':')[1]!;
  });

  it('puts this window\'s cards first and each other folder under its heading', () => {
    draw();
    expect(listed('.cards')).toEqual(['a', '[identity pas · 2]', 'b', 'c', '[shop · 1]', 'd']);
    expect(listed('.idle-list')).toEqual(['i', '[identity pas · 1]', 'j']);
  });

  it('marks the repository and the folder each with its own named icon', () => {
    draw();
    const head = root.querySelector('.cards .group')!;
    expect(head.getAttribute('role')).toBe('heading');
    expect(head.querySelector('.group-repo svg')?.getAttribute('aria-label')).toBe('Repository');
    expect(head.querySelector('.group-folder svg')?.getAttribute('aria-label')).toBe('Folder');
    const plain = root.querySelectorAll('.cards .group')[1]!;
    expect(plain.querySelector<HTMLElement>('.group-repo')?.hidden).toBe(true);
  });

  it('leaves no heading and keeps the cards\' nodes once the grouping ends', () => {
    draw();
    const before = card('b');
    draw(false);
    expect(root.querySelectorAll('.group')).toHaveLength(0);
    expect(card('b')).toBe(before);
    expect(before.dataset.group).toBeUndefined();
  });
});

describe('a heading of a window that is open', () => {
  const groups = [
    { key: '/w/shop', folder: 'shop', ids: ['claude-code:b', 'claude-code:j'], reachable: true as const },
    { key: '/w/docs', folder: 'docs', ids: ['claude-code:c'] },
  ];
  const draw = (over = groups): void => renderApp(root, model(
    [rec('a'), rec('b'), rec('c'), rec('j', { state: 'idle' })], { others: { count: 3, needsYou: 0, shown: true, groups: over } },
  ), post);
  const head = (container: string, index = 0): HTMLElement => root.querySelectorAll<HTMLElement>(`${container} .group`)[index]!;

  it('has a button that goes to the window, and stays a heading', () => {
    draw();
    const button = head('.cards').querySelector<HTMLButtonElement>('button.group-go')!;
    expect(head('.cards').getAttribute('role')).toBe('heading');
    expect(button.hidden).toBe(false);
    expect(button.title).toBe('Go to this window');
    expect(button.getAttribute('aria-label')).toBe('Go to this window');
    button.click();
    expect(posted).toEqual([{ type: 'switchWindow', key: '/w/shop' }]);
  });

  it('goes there on a click anywhere on the heading, once', () => {
    draw();
    head('.cards').querySelector<HTMLElement>('.group-name')!.click();
    expect(posted).toEqual([{ type: 'switchWindow', key: '/w/shop' }]);
    expect(head('.cards').classList.contains('reachable')).toBe(true);
  });

  it('does the same in the idle list', () => {
    draw();
    head('.idle-list').querySelector<HTMLButtonElement>('button.group-go')!.click();
    expect(posted).toEqual([{ type: 'switchWindow', key: '/w/shop' }]);
  });

  it('offers nothing on a heading whose window is not known to be open', () => {
    draw();
    const plain = head('.cards', 1);
    expect(plain.querySelector<HTMLElement>('.group-go')?.hidden).toBe(true);
    expect(plain.classList.contains('reachable')).toBe(false);
    plain.click();
    expect(posted).toEqual([]);
  });

  it('follows the window as it closes and opens again', () => {
    draw();
    draw([{ ...groups[0]!, reachable: undefined as never }, groups[1]!].map(({ reachable, ...g }) => (reachable ? { ...g, reachable } : g)) as typeof groups);
    head('.cards').click();
    expect(posted).toEqual([]);
    expect(head('.cards').querySelector<HTMLElement>('.group-go')?.hidden).toBe(true);
    draw();
    head('.cards').click();
    expect(posted).toEqual([{ type: 'switchWindow', key: '/w/shop' }]);
  });
});

describe('closed sessions', () => {
  const closed = (id: string, over: Partial<ViewRecord> = {}): ViewRecord =>
    rec(id, { state: 'closed', stateSince: NOW - 2 * 3_600_000, ...over });
  const toggle = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('.closed-toggle')!;
  const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.closed-row')];
  const strip = (): HTMLElement => root.querySelector<HTMLElement>('.closed')!;
  const draw = (records: ViewRecord[], ui?: UiStateStore): void => renderApp(root, model(records), post, ui);

  it('are one counted line, folded, and no cards', () => {
    draw([closed('c'), closed('d'), rec('w')]);

    expect(cards().map((c) => c.dataset.id)).toEqual(['claude-code:w']);
    expect(strip().hidden).toBe(false);
    expect(text(root.querySelector('.closed-count'))).toBe('2 closed sessions');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector<HTMLElement>('.closed-list')?.hidden).toBe(true);
  });

  it('are not mistaken for the interrupted one, which stays a card', () => {
    draw([closed('c', { interrupted: true })]);
    expect(card('c')).toBeDefined();
    expect(strip().hidden).toBe(true);
  });

  it('open from their row, and are forgotten one by one or all at once', () => {
    draw([closed('c'), closed('d')]);
    toggle().click();

    expect(text(rows()[0]!.querySelector('.closed-title'))).toBe('webshop c');
    expect(text(rows()[0]!.querySelector('.age'))).toBe('2h');
    rows()[0]!.click();
    rows()[1]!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
    expect(posted).toEqual([{ type: 'open', id: 'claude-code:c' }, { type: 'dismiss', id: 'claude-code:d' }]);

    posted.length = 0;
    root.querySelector<HTMLButtonElement>('.closed-remove-all')!.click();
    expect(posted).toEqual([{ type: 'dismiss', id: 'claude-code:c' }, { type: 'dismiss', id: 'claude-code:d' }]);
  });

  it('keep the focus in the list when the row under it goes', () => {
    draw([closed('c'), closed('d')]);
    toggle().click();
    rows()[0]!.querySelector<HTMLButtonElement>('button.dismiss')!.focus();

    draw([closed('d')]);

    expect(document.activeElement).toBe(rows()[0]);
  });

  it('remember being open, without forgetting the idle line', () => {
    let saved: ReturnType<UiStateStore['load']> = { idleOpen: true };
    const ui: UiStateStore = { load: () => saved, save: (state) => { saved = state; } };
    draw([closed('c'), rec('i', { state: 'idle' })], ui);

    toggle().click();

    expect(saved).toEqual({ idleOpen: true, closedOpen: true });
  });

  it('leave the view saying that nothing is active', () => {
    draw([closed('c')]);
    expect(text(root.querySelector('.empty'))).toBe('No active sessions.');
    expect(root.querySelector<HTMLElement>('.foot')?.hidden).toBe(false);
  });
});

describe('closed sessions, while they load and as they leave', () => {
  const closed = (id: string, over: Partial<ViewRecord> = {}): ViewRecord => rec(id, { state: 'closed', ...over });
  const toggle = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('.closed-toggle')!;
  const rows = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.closed-row')];
  const removeAll = (): HTMLButtonElement => root.querySelector<HTMLButtonElement>('.closed-remove-all')!;
  const draw = (records: ViewRecord[]): void => renderApp(root, model(records), post);

  it('are neither a row nor a card until their transcript says which they are', () => {
    draw([closed('c', { loading: true }), closed('d')]);
    expect(rows().map((r) => r.dataset.id)).toEqual(['claude-code:d']);
    expect(text(root.querySelector('.closed-count'))).toBe('1 closed session');
    expect(cards()).toHaveLength(0);
    removeAll().click();
    expect(posted).toEqual([{ type: 'dismiss', id: 'claude-code:d' }]);

    draw([closed('c', { interrupted: true }), closed('d')]);

    expect(card('c')).toBeDefined();
    expect(rows()).toHaveLength(1);
  });

  it('name each × and say which session it removes', () => {
    draw([closed('c')]);
    toggle().click();
    const remove = rows()[0]!.querySelector('button.dismiss')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove from the list');
    expect(document.getElementById(remove.getAttribute('aria-describedby')!)?.textContent).toBe('webshop c');
  });

  it('mark the one open here', () => {
    draw([closed('c', { here: true }), closed('d')]);
    expect(rows().map((r) => r.classList.contains('open-here'))).toEqual([true, false]);
  });

  it('hand the focus on when the last one goes', () => {
    draw([closed('c'), rec('w'), rec('i', { state: 'idle' })]);
    removeAll().focus();
    draw([rec('w'), rec('i', { state: 'idle' })]);
    expect(document.activeElement).toBe(root.querySelector('.idle-toggle'));

    draw([closed('c'), rec('w')]);
    toggle().click();
    rows()[0]!.querySelector<HTMLButtonElement>('button.dismiss')!.focus();
    draw([rec('w')]);
    expect(document.activeElement).toBe(card('w'));
  });
});
