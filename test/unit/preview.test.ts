// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewModel, ViewRecord, WebviewMessage } from '../../src/webview/protocol';
import { attachPreview, MAX_PREVIEW_TEXT, placePreview, type PreviewController } from '../../src/webview/preview';
import { renderApp } from '../../src/webview/render';
import { getStrings } from '../../src/view/strings';

const NOW = 1_800_000_000_000;
const DELAY = 350;

const rec = (sessionId: string, over: Partial<ViewRecord> = {}): ViewRecord => ({
  id: `claude-code:${sessionId}`,
  source: 'claude-code',
  sessionId,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  canOpen: true,
  title: `webshop ${sessionId}`,
  ...over,
});

const makeModel = (records: ViewRecord[], over: Partial<ViewModel> = {}): ViewModel => ({
  records,
  viewMode: 'auto',
  now: NOW,
  locale: 'en',
  strings: getStrings('en'),
  previewDelayMs: DELAY,
  homeFound: true,
  lookedFor: ['Claude Code'],
  loaded: true,
  notices: [],
  ...over,
});

const tokens = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({ input, output, cacheRead, cacheWrite });

let root: HTMLElement;
let posted: WebviewMessage[];
let current: ViewModel;
let preview: PreviewController;
const post = (m: WebviewMessage): void => { posted.push(m); };

/** Draws `next` and tells the preview, as the webview's message handler does. */
function show(next: ViewModel): void {
  current = next;
  renderApp(root, current, post);
  preview.update();
}

const card = (sessionId: string): HTMLElement => {
  const found = [...root.querySelectorAll<HTMLElement>('[data-card]')].find((c) => c.dataset.id === `claude-code:${sessionId}`);
  if (!found) throw new Error(`no card for ${sessionId}`);
  return found;
};
const dialog = (): HTMLElement | null => root.querySelector<HTMLElement>('[role="dialog"]');
const openDialog = (): HTMLElement => {
  const found = dialog();
  if (!found) throw new Error('no preview');
  return found;
};
const text = (el: Element | null | undefined): string => el?.textContent ?? '';
/** The value next to the label `name` in the preview's key/value block, without the text of its controls. */
const field = (name: string): string => {
  const label = [...openDialog().querySelectorAll('dt')].find((dt) => text(dt) === name);
  const value = label?.nextElementSibling?.cloneNode(true);
  if (!(value instanceof Element)) return '';
  for (const control of value.querySelectorAll('button')) control.remove();
  return text(value);
};
const button = (name: string): HTMLButtonElement => {
  const found = [...openDialog().querySelectorAll('button')].find((b) => text(b) === name || b.getAttribute('aria-label') === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
};

const hover = (target: Element, from: Element | null = null): void => {
  target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: from }));
};
/** The part of a card that opens its preview when the pointer rests on it: its body, or its title when it has none. */
const zone = (of: HTMLElement): HTMLElement => {
  const found = of.querySelector<HTMLElement>('[data-preview-zone]');
  if (!found) throw new Error('no preview zone');
  return found;
};
/** Puts the pointer on that part of `of`. */
const rest = (of: HTMLElement, from: Element | null = null): void => hover(zone(of), from);
const leave = (target: Element, to: Element | null = null): void => {
  target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to }));
};
const key = (target: Element, k: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  root = document.createElement('main');
  document.body.append(root);
  posted = [];
  current = makeModel([rec('a'), rec('b')]);
  preview = attachPreview(root, (id) => current.records.find((r) => r.id === id), () => current, post);
  show(current);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('attachPreview', () => {
  it('opens after the delay and closes on Escape', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY - 1);
    expect(dialog()).toBeNull();

    vi.advanceTimersByTime(1);
    expect(dialog()).not.toBeNull();
    expect(text(openDialog().querySelector('.preview-title'))).toBe('webshop a');

    const escape = key(document.body, 'Escape');

    expect(escape.defaultPrevented).toBe(true);
    expect(dialog()).toBeNull();
  });

  it('uses the delay from the model', () => {
    show(makeModel(current.records, { previewDelayMs: 1000 }));

    rest(card('a'));
    vi.advanceTimersByTime(999);
    expect(dialog()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(dialog()).not.toBeNull();
  });

  it('is a dialog named by its title, placed in the view root', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const d = openDialog();
    const labelId = d.getAttribute('aria-labelledby') ?? '';

    expect(d.parentElement).toBe(root);
    expect(text(document.getElementById(labelId))).toBe('webshop a');
    expect(labelId).toMatch(/^[a-z0-9-]+$/);
  });

  it('does not open when the pointer leaves the card before the delay', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY - 50);
    leave(card('a'), document.body);
    vi.advanceTimersByTime(DELAY);

    expect(dialog()).toBeNull();
  });

  it('opens from the body of a card: its message and the lines with it', () => {
    show(makeModel([rec('a', { lastOutput: 'Rounding is fixed in the cart total.' }), rec('b')]));
    const body = card('a').querySelector('.body');
    if (!body) throw new Error('no body');

    hover(body, card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(dialog()).not.toBeNull();
  });

  it('does not open from the title of a card that has a body', () => {
    show(makeModel([rec('a', { lastOutput: 'Rounding is fixed in the cart total.' }), rec('b')]));
    const title = card('a').querySelector('.title');
    if (!title) throw new Error('no title');

    hover(title, card('a'));
    vi.advanceTimersByTime(DELAY * 3);

    expect(dialog()).toBeNull();
  });

  it('opens from the title of a card that has no body', () => {
    const title = card('a').querySelector('.title');
    if (!title) throw new Error('no title');

    hover(title, card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(dialog()).not.toBeNull();
  });

  it('moves the place it opens from to the body when a card gets one', () => {
    const title = card('a').querySelector('.title');
    if (!title) throw new Error('no title');
    show(makeModel([rec('a', { lastOutput: 'Rounding is fixed in the cart total.' }), rec('b')]));

    hover(title, card('a'));
    vi.advanceTimersByTime(DELAY * 3);
    expect(dialog()).toBeNull();

    show(makeModel([rec('a'), rec('b')]));
    leave(title, card('a'));
    hover(title, card('a'));
    vi.advanceTimersByTime(DELAY);
    expect(dialog()).not.toBeNull();
  });

  it('does not open from the rest of the card, which stays a plain click target', () => {
    show(makeModel([rec('a', { lastOutput: 'Rounding is fixed in the cart total.', branch: 'develop' }), rec('b')]));
    const footer = card('a').querySelector('.footer');
    if (!footer) throw new Error('no footer');

    hover(card('a'));
    hover(footer, card('a'));
    vi.advanceTimersByTime(DELAY * 3);

    expect(dialog()).toBeNull();
  });

  it('does not open when the pointer moves from there to the rest of the card before the delay', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY - 50);
    leave(zone(card('a')), card('a'));
    hover(card('a'), zone(card('a')));
    vi.advanceTimersByTime(DELAY);

    expect(dialog()).toBeNull();
  });

  it('stays closed after its close button while the pointer is still where it opened from, and opens again on a return', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    button('Close').click();
    // The preview is gone from under the pointer, which is now found on the same part of the card again.
    rest(card('a'));
    vi.advanceTimersByTime(DELAY * 3);
    expect(dialog()).toBeNull();

    leave(zone(card('a')), document.body);
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    expect(dialog()).not.toBeNull();
  });

  it('stays closed after Escape while the pointer is still where it opened from', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    key(document.body, 'Escape');
    rest(card('a'));
    vi.advanceTimersByTime(DELAY * 3);

    expect(dialog()).toBeNull();
  });

  it('stays open while the pointer moves from the card into the preview, and closes when it leaves both', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const d = openDialog();

    leave(card('a'), d);
    hover(d, card('a'));
    vi.advanceTimersByTime(1000);
    expect(dialog()).not.toBeNull();

    leave(d, document.body);
    vi.advanceTimersByTime(1000);
    expect(dialog()).toBeNull();
  });

  it('stays open while the pointer moves inside the card', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const title = card('a').querySelector('.title');
    if (!title) throw new Error('no title');

    leave(card('a'), title);
    hover(title, card('a'));
    vi.advanceTimersByTime(1000);

    expect(dialog()).not.toBeNull();
  });

  it('survives a model update arriving mid-hover, and updates its content in place', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY - 100);
    show(makeModel([rec('a', { title: 'webshop renamed' }), rec('b')]));
    vi.advanceTimersByTime(100);
    const d = openDialog();
    expect(text(d.querySelector('.preview-title'))).toBe('webshop renamed');

    show(makeModel([rec('a', { title: 'webshop renamed again', state: 'yourTurn' }), rec('b')]));

    expect(dialog()).toBe(d);
    expect(text(d.querySelector('.preview-title'))).toBe('webshop renamed again');
    expect(field('State')).toContain('Your turn');
  });

  it('closes when its record leaves the model or stops being a card', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    show(makeModel([rec('a', { state: 'idle' }), rec('b')]));
    expect(dialog()).toBeNull();

    rest(card('b'));
    vi.advanceTimersByTime(DELAY);
    show(makeModel([rec('a')]));
    expect(dialog()).toBeNull();
  });

  it('closes when a drag starts', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    card('b').dispatchEvent(new Event('dragstart', { bubbles: true }));

    expect(dialog()).toBeNull();
  });

  it('opens on Space on a focused card, moves focus into it, and gives focus back on Escape', () => {
    card('a').focus();

    const space = key(card('a'), ' ');

    expect(space.defaultPrevented).toBe(true);
    const d = openDialog();
    expect(d.contains(document.activeElement)).toBe(true);

    key(document.activeElement ?? d, 'Escape');

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(card('a'));
  });

  it('leaves Space on a control inside the card alone', () => {
    show(makeModel([rec('a', { peerName: 'webshop-98' })]));
    // The card holds no control of its own today; the guard is for any control a card gains.
    const copy = card('a').appendChild(document.createElement('button'));
    copy.focus();

    const space = key(copy, ' ');

    expect(space.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });

  it('does not move focus when opened by hover', () => {
    card('b').focus();

    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(dialog()).not.toBeNull();
    expect(document.activeElement).toBe(card('b'));
  });

  it('closes a keyboard-opened preview when focus leaves both card and preview', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    card('a').focus();
    key(card('a'), ' ');

    outside.focus();
    vi.advanceTimersByTime(0);

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it('has a close button that gives focus back to the card', () => {
    card('a').focus();
    key(card('a'), ' ');

    button('Close').click();

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(card('a'));
  });

  it('shows unknown for missing values and the task items when known', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(field('Name')).toBe('unknown');
    expect(field('Location')).toBe('unknown');
    expect(field('Model')).toBe('unknown');
    expect(field('Tokens')).toBe('unknown');
    expect(field('Context')).toBe('unknown');
    expect(openDialog().querySelector('.preview-tasks')?.closest('[hidden]')).not.toBeNull();

    const progress = {
      done: 1,
      total: 3,
      current: 'Settings page',
      items: [
        { label: 'Counter store', status: 'done' as const },
        { label: 'Settings page', status: 'inProgress' as const },
        { label: 'Tests', status: 'pending' as const },
      ],
    };
    show(makeModel([rec('a', {
      peerName: 'webshop-9c', branch: 'fix/login-rate-limit', cwd: 'C:\\work\\webshop', model: 'claude-x', effort: 'high',
      stateSince: NOW - 12_000, progress,
    }), rec('b')]));

    expect(field('State')).toBe('Working · 12s');
    expect(field('Name')).toContain('webshop-9c');
    expect(field('Location')).toBe('fix/login-rate-limit · C:\\work\\webshop');
    expect(field('Model')).toBe('claude-x · high');
    const items = [...openDialog().querySelectorAll('.preview-tasks li')];
    expect(items.map((li) => text(li.querySelector('.task-label')))).toEqual(['Counter store', 'Settings page', 'Tests']);
    expect(items.map((li) => li.getAttribute('data-status'))).toEqual(['done', 'inProgress', 'pending']);
    expect(items[1]?.getAttribute('aria-current')).toBe('step');
    expect(text(openDialog().querySelector('.preview-tasks-count'))).toBe('1/3');
  });

  it('breaks the tokens down and reads the subagent lines as unknown until they are counted', () => {
    show(makeModel([rec('a', { tokens: { main: tokens(1000, 2000, 30_000, 4000), contextSize: 120_000 } }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(field('Tokens')).toContain('37K+');
    expect(field('Context')).toBe('120K');
    const table = openDialog().querySelector('table');
    const row = (name: string): string[] => {
      const tr = [...(table?.querySelectorAll('tr') ?? [])].find((r) => text(r.querySelector('th')) === name);
      return [...(tr?.querySelectorAll('td') ?? [])].map((td) => text(td));
    };
    expect([...(table?.querySelectorAll('thead th') ?? [])].map((th) => text(th))).toEqual(['Main session', 'Subagents']);
    expect(row('Input')).toEqual(['1K', 'unknown']);
    expect(row('Output')).toEqual(['2K', 'unknown']);
    expect(row('Cache read')).toEqual(['30K', 'unknown']);
    expect(row('Cache write')).toEqual(['4K', 'unknown']);

    show(makeModel([rec('a', { tokens: { main: tokens(1000, 2000, 30_000, 4000), subagents: tokens(500, 500, 0, 0) } }), rec('b')]));

    expect(field('Tokens')).toContain('38K');
    expect(field('Tokens')).not.toContain('+');
    expect(row('Input')).toEqual(['1K', '500']);
  });

  it('renders hostile output as text and bounds it', () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const long = hostile + 'x'.repeat(MAX_PREVIEW_TEXT * 2) + ' the end';
    show(makeModel([rec('a', { title: '<b>webshop</b>', lastOutput: long, peerName: '<i>peer</i>', branch: '<u>b</u>' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const d = openDialog();
    const output = text(d.querySelector('.preview-output'));

    expect(MAX_PREVIEW_TEXT).toBe(4000);
    expect(d.querySelectorAll('img, script, b, i, u')).toHaveLength(0);
    expect(text(d.querySelector('.preview-title'))).toBe('<b>webshop</b>');
    expect(output.length).toBeLessThanOrEqual(MAX_PREVIEW_TEXT + 1);
    expect(output.startsWith('…')).toBe(true);
    expect(output.endsWith(' the end')).toBe(true);

    show(makeModel([rec('a', { lastOutput: hostile }), rec('b')]));
    expect(text(d.querySelector('.preview-output'))).toBe(hostile);
    expect(d.querySelectorAll('img, script')).toHaveLength(0);
  });

  it('names the open action as the record\'s tool asks', () => {
    show(makeModel([rec('a', { openLabel: 'Open Codex' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    button('Open Codex').click();
    expect(posted).toContainEqual({ type: 'open', id: 'claude-code:a' });
  });

  it('posts markSeen, copyName and open from its footer', () => {
    show(makeModel([rec('a', { peerName: 'webshop-9c' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    button('Mark as seen').click();
    button('Copy name').click();
    expect(dialog()).not.toBeNull();
    button('Go to session').click();

    expect(posted).toEqual([
      { type: 'markSeen', id: 'claude-code:a' },
      { type: 'copyName', id: 'claude-code:a' },
      { type: 'open', id: 'claude-code:a' },
    ]);
    // Going to the session is done with the preview.
    expect(dialog()).toBeNull();
  });

  it('says "Copied" on both copy controls for about 1.5 s', () => {
    show(makeModel([rec('a', { peerName: 'webshop-9c' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const inline = openDialog().querySelector<HTMLButtonElement>('dd .copy');
    const footer = [...openDialog().querySelectorAll<HTMLButtonElement>('.preview-footer button')].find((b) => text(b) === 'Copy name');
    if (footer === undefined) throw new Error('no footer copy button');

    footer.click();
    inline?.click();
    const copied = [text(footer), footer.classList.contains('copied'), inline?.getAttribute('aria-label'), inline?.classList.contains('copied')];
    vi.advanceTimersByTime(1500);

    expect(copied).toEqual(['Copied', true, 'Copied', true]);
    expect([text(footer), footer.classList.contains('copied'), inline?.getAttribute('aria-label'), inline?.classList.contains('copied')])
      .toEqual(['Copy name', false, 'Copy name', false]);
  });

  it('copies the name from the name line too, and offers no copy without a name', () => {
    show(makeModel([rec('a', { peerName: 'webshop-9c' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const inline = openDialog().querySelector<HTMLButtonElement>('dd .copy');

    inline?.click();
    expect(posted).toEqual([{ type: 'copyName', id: 'claude-code:a' }]);

    show(makeModel([rec('a'), rec('b')]));
    const shown = [...openDialog().querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden && b.closest('[hidden]') === null);
    expect(shown.some((b) => text(b) === 'Copy name' || b.getAttribute('aria-label') === 'Copy name')).toBe(false);
  });

  it('says why a session cannot be opened on its open button', () => {
    show(makeModel([rec('a', { canOpen: false, cannotOpenReason: 'This session runs outside VS Code, so it cannot be opened from here.' }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(button('Go to session').getAttribute('title')).toBe('This session runs outside VS Code, so it cannot be opened from here.');
  });

  it('positions itself through the CSSOM', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    const d = openDialog();

    expect(d.style.getPropertyValue('left')).toMatch(/^-?\d+(\.\d+)?px$/);
    expect(d.style.getPropertyValue('top')).toMatch(/^-?\d+(\.\d+)?px$/);
  });

  it('switches to another card hovered after the delay', () => {
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
    leave(card('a'), card('b'));
    rest(card('b'), card('a'));
    vi.advanceTimersByTime(DELAY);

    expect(text(openDialog().querySelector('.preview-title'))).toBe('webshop b');
    expect(root.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });
});

describe('the tool in the preview', () => {
  /** A session of `source`, keyed by that source as the host keys it. */
  const of = (source: string, sessionId: string, over: Partial<ViewRecord> = {}): ViewRecord =>
    rec(sessionId, { id: `${source}:${sessionId}`, source, ...over });
  const cardById = (id: string): HTMLElement => {
    const found = [...root.querySelectorAll<HTMLElement>('[data-card]')].find((c) => c.dataset.id === id);
    if (!found) throw new Error(`no card for ${id}`);
    return found;
  };
  /** Shows `record` beside the session 'b' and opens the preview on it. */
  const openOn = (record: ViewRecord): void => {
    show(makeModel([record, rec('b')]));
    rest(cardById(record.id));
    vi.advanceTimersByTime(DELAY);
  };
  const isShown = (el: Element | null | undefined): boolean =>
    el instanceof HTMLElement && el.closest('[hidden]') === null;
  const label = (name: string): HTMLElement | undefined =>
    [...openDialog().querySelectorAll<HTMLElement>('dt')].find((dt) => text(dt) === name);
  const shownLabels = (): string[] => [...openDialog().querySelectorAll<HTMLElement>('dt')].filter(isShown).map((dt) => text(dt));
  const copyControls = (): HTMLButtonElement[] => [...openDialog().querySelectorAll<HTMLButtonElement>('button')]
    .filter((b) => text(b) === 'Copy name' || b.getAttribute('aria-label') === 'Copy name');

  it('names the tool in a row of its own', () => {
    openOn(rec('a'));

    expect(field('Tool')).toBe('Claude Code');
    expect(shownLabels()).toEqual(['State', 'Tool', 'Name', 'Location', 'Model', 'Tokens', 'Context']);

    show(makeModel([rec('a'), rec('b')], { locale: 'tr', strings: getStrings('tr') }));

    expect(field('Araç')).toBe('Claude Code');
  });

  it('leaves the peer-name row and the copy controls out for a tool without peer names', () => {
    openOn(of('codex', 'x', { peerName: 'webshop-01' }));

    expect(field('Tool')).toBe('Codex');
    expect(isShown(label('Name'))).toBe(false);
    expect(isShown(label('Name')?.nextElementSibling)).toBe(false);
    expect(text(openDialog())).not.toContain('webshop-01');
    expect(copyControls().filter(isShown)).toEqual([]);

    // The same preview shown for a Claude Code session brings them back.
    show(makeModel([of('codex', 'x', { peerName: 'webshop-01' }), rec('b', { peerName: 'webshop-02' })]));
    leave(cardById('codex:x'), card('b'));
    rest(card('b'), cardById('codex:x'));
    vi.advanceTimersByTime(DELAY);

    expect(isShown(label('Name'))).toBe(true);
    expect(field('Name')).toBe('webshop-02');
    expect(copyControls().filter(isShown)).toHaveLength(2);
  });

  it('keeps "unknown" for a Claude Code session without a peer name', () => {
    openOn(rec('a'));

    expect(isShown(label('Name'))).toBe(true);
    expect(field('Name')).toBe('unknown');
    expect(copyControls().filter(isShown)).toEqual([]);
  });

  it('hides the subagent column for a tool without subagents', () => {
    openOn(of('codex', 'x', { tokens: { main: tokens(1000, 2000, 30_000, 4000), contextSize: 120_000 } }));
    const table = openDialog().querySelector('table');

    expect(field('Tokens')).toBe('37K');
    expect(text(openDialog())).not.toContain('Subagents not counted yet');
    expect([...(table?.querySelectorAll('thead th') ?? [])].filter(isShown).map((th) => text(th))).toEqual(['Main session']);
    const rows = [...(table?.querySelectorAll('tbody tr') ?? [])];
    expect(rows.map((tr) => [...tr.querySelectorAll('td')].filter(isShown).map((td) => text(td))))
      .toEqual([['1K'], ['2K'], ['30K'], ['4K']]);
  });

  it('has no Tool row for an unknown tool', () => {
    openOn(of('other', 'u'));

    expect(isShown(label('Tool'))).toBe(false);
    expect(isShown(label('Tool')?.nextElementSibling)).toBe(false);
    expect(shownLabels()).toEqual(['State', 'Name', 'Location', 'Model', 'Tokens', 'Context']);
    // An unknown tool keeps the peer-name row as it was.
    expect(field('Name')).toBe('unknown');
  });
});

describe('placePreview', () => {
  const area = (width: number, height: number) => ({ left: 0, top: 0, right: width, bottom: height });
  const rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  const inside = (p: { left: number; top: number }, size: { width: number; height: number }, a: ReturnType<typeof area>): boolean =>
    p.left >= a.left && p.top >= a.top && p.left + size.width <= a.right && p.top + size.height <= a.bottom;

  it('sits beside the card on the right where there is room', () => {
    const a = area(820, 480);
    const size = { width: 380, height: 300 };

    const p = placePreview(rect(8, 8, 268, 160), size, a);

    expect(p.left).toBeGreaterThanOrEqual(268);
    expect(p.top).toBe(8);
    expect(inside(p, size, a)).toBe(true);
  });

  it('sits on the left when the card is at the right edge', () => {
    const a = area(820, 480);
    const size = { width: 380, height: 300 };

    const p = placePreview(rect(552, 312, 812, 472), size, a);

    expect(p.left + size.width).toBeLessThanOrEqual(552);
    expect(inside(p, size, a)).toBe(true);
  });

  it('goes below or above a full-width card in a narrow view', () => {
    const a = area(480, 480);
    const size = { width: 380, height: 300 };

    const below = placePreview(rect(8, 8, 472, 160), size, a);
    const above = placePreview(rect(8, 320, 472, 472), size, a);

    expect(below.top).toBeGreaterThanOrEqual(160);
    expect(above.top + size.height).toBeLessThanOrEqual(320);
    expect(inside(below, size, a) && inside(above, size, a)).toBe(true);
  });

  describe('over a full-width card in a short, wide view', () => {
    const a = area(1100, 260);
    const size = { width: 416, height: 250 };
    const card = rect(8, 8, 1092, 60);

    it('keeps the pointer on the card by standing at the far end from a pointer at the left', () => {
      const p = placePreview(card, size, a, { pointerX: 200 });

      expect(p.left).toBeGreaterThan(200);
      expect(inside(p, size, a)).toBe(true);
    });

    it('stands at the left end for a pointer at the right', () => {
      const p = placePreview(card, size, a, { pointerX: 900 });

      expect(p.left + size.width).toBeLessThan(900);
      expect(inside(p, size, a)).toBe(true);
    });

    it('leaves the pointer uncovered wherever it is, when the view is wide enough for that', () => {
      for (const x of [10, 150, 300, 550, 800, 1000, 1090]) {
        const p = placePreview(card, size, a, { pointerX: x });

        expect(x < p.left || x > p.left + size.width, `pointer at ${x}`).toBe(true);
      }
    });

    it('keeps the old place without a pointer (keyboard), and stays inside a view too narrow to dodge', () => {
      expect(placePreview(card, size, a).left).toBe(8);

      const narrow = area(480, 260);
      const p = placePreview(rect(8, 8, 472, 60), { width: 380, height: 250 }, narrow, { pointerX: 240 });

      expect(inside(p, { width: 380, height: 250 }, narrow)).toBe(true);
    });
  });

  describe('over a full-width card in a narrow view', () => {
    const a = area(640, 400);
    const size = { width: 416, height: 380 };

    it('opens under the title of an upper card, shortened to the room there, and leaves the title uncovered', () => {
      const title = rect(32, 48, 596, 68);

      const p = placePreview(rect(16, 8, 612, 190), size, a, { zone: title, pointerX: 300 });

      expect(p.top).toBeGreaterThanOrEqual(title.bottom);
      expect(p.maxHeight).toBeDefined();
      expect(p.top + (p.maxHeight ?? size.height)).toBeLessThanOrEqual(a.bottom);
      expect(p.maxHeight ?? 0).toBeGreaterThanOrEqual(180);
    });

    it('opens over the title of a lower card, and leaves the title uncovered', () => {
      const title = rect(32, 250, 596, 270);

      const p = placePreview(rect(16, 210, 612, 392), size, a, { zone: title, pointerX: 300 });

      expect(p.top).toBeGreaterThanOrEqual(a.top);
      expect(p.top + Math.min(size.height, p.maxHeight ?? size.height)).toBeLessThanOrEqual(title.top);
    });

    it('is not shortened where it fits whole under the title', () => {
      const p = placePreview(rect(16, 8, 612, 190), { width: 416, height: 200 }, a, { zone: rect(32, 48, 596, 68) });

      expect(p.top).toBeGreaterThanOrEqual(68);
      expect(p.maxHeight).toBeUndefined();
    });
  });

  it('keeps off the pointer in a view too short to open under or over the title', () => {
    const a = area(1100, 260);
    const size = { width: 416, height: 250 };

    const p = placePreview(rect(8, 100, 1092, 150), size, a, { zone: rect(300, 110, 600, 130), pointerX: 400 });

    expect(p.left).toBeGreaterThan(400);
    expect(p.maxHeight).toBeUndefined();
    expect(inside(p, size, a)).toBe(true);
  });

  it('always stays fully inside the view, whatever the corner and size', () => {
    for (const [w, h] of [[820, 480], [480, 480], [820, 200]] as const) {
      const a = area(w, h);
      const size = { width: Math.min(380, w - 8), height: Math.min(300, h - 8) };
      const cards = [rect(8, 8, 268, 60), rect(w - 268, 8, w - 8, 60), rect(8, h - 60, 268, h - 8), rect(w - 268, h - 60, w - 8, h - 8)];
      for (const c of cards) {
        const p = placePreview(c, size, a);
        expect(inside(p, size, a), `${w}x${h} card at ${c.left},${c.top}`).toBe(true);
      }
    }
  });
});

describe('background commands in the preview', () => {
  const rows = (): HTMLElement[] => [...openDialog().querySelectorAll<HTMLElement>('.preview-jobs li')];
  const openOn = (jobs: ViewRecord['jobs']): void => {
    show(makeModel([rec('a', { jobs }), rec('b')]));
    rest(card('a'));
    vi.advanceTimersByTime(DELAY);
  };

  it('lists each command with its state and how long it has run or since when it ended', () => {
    openOn([
      { status: 'running', label: 'Build the shop', startedAt: NOW - 125_000 },
      { status: 'failed', label: 'Run the tests', startedAt: NOW - 300_000, endedAt: NOW - 40_000 },
      { status: 'done', startedAt: NOW - 300_000, endedAt: NOW - 7_000 },
      { status: 'stopped', label: 'Watch the logs' },
    ]);

    expect(text(openDialog().querySelector('.preview-jobs-label'))).toBe('Background commands');
    expect(rows().map((li) => li.getAttribute('data-status'))).toEqual(['running', 'failed', 'done', 'stopped']);
    expect(rows().map((li) => text(li.querySelector('.job-label')))).toEqual(['Build the shop', 'Run the tests', 'Command', 'Watch the logs']);
    expect(rows().map((li) => text(li.querySelector('.job-state')))).toEqual(['running · 2m', 'failed · 40s', 'done · 7s', 'stopped']);
    expect(rows().map((li) => li.querySelector('.age')?.getAttribute('data-since') ?? null))
      .toEqual([String(NOW - 125_000), String(NOW - 40_000), String(NOW - 7_000), null]);
  });

  it('hides the block without background commands', () => {
    openOn(undefined);

    expect(openDialog().querySelector('.preview-jobs')?.closest('[hidden]')).not.toBeNull();
  });

  it('follows the commands while it is open', () => {
    openOn([{ status: 'running', label: 'Build the shop', startedAt: NOW - 5_000 }]);

    show(makeModel([rec('a', { jobs: [{ status: 'done', label: 'Build the shop', startedAt: NOW - 5_000, endedAt: NOW }] }), rec('b')]));

    expect(rows().map((li) => li.getAttribute('data-status'))).toEqual(['done']);
    expect(text(rows()[0]?.querySelector('.job-state'))).toBe('done · 0s');

    show(makeModel([rec('a'), rec('b')]));

    expect(openDialog().querySelector('.preview-jobs')?.closest('[hidden]')).not.toBeNull();
  });
});
