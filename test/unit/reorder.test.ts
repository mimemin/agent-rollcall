// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { ViewModel, ViewRecord, WebviewMessage } from '../../src/webview/protocol';
import { attachReorder } from '../../src/webview/reorder';
import { renderApp } from '../../src/webview/render';
import { getStrings } from '../../src/view/strings';

const rec = (sessionId: string, over: Partial<ViewRecord> = {}): ViewRecord => ({
  id: `claude-code:${sessionId}`,
  source: 'claude-code',
  sessionId,
  state: 'working',
  endsWithQuestion: false,
  activeSubagents: 0,
  canOpen: false,
  title: `webshop ${sessionId}`,
  peerName: `webshop-${sessionId}`,
  ...over,
});

const model = (records: ViewRecord[]): ViewModel => ({
  records,
  viewMode: 'auto',
  now: 1_800_000_000_000,
  locale: 'en',
  strings: getStrings('en'),
  previewDelayMs: 350,
  homeFound: true,
  lookedFor: ['Claude Code'],
  loaded: true,
  notices: [],
});

let root: HTMLElement;
let posted: WebviewMessage[];
const post = (m: WebviewMessage): void => { posted.push(m); };

const cards = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-card]')];
const card = (sessionId: string): HTMLElement => {
  const found = cards().find((c) => c.dataset.id === `claude-code:${sessionId}`);
  if (!found) throw new Error(`no card for ${sessionId}`);
  return found;
};
const shownOrder = (): string[] => cards().map((c) => (c.dataset.id ?? '').replace('claude-code:', ''));
const ids = (...sessionIds: string[]): string[] => sessionIds.map((s) => `claude-code:${s}`);

/** happy-dom has no DragEvent: a plain event carrying a stub data transfer stands in for one. */
function drag(type: string, target: Element): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const data: Record<string, string> = {};
  Object.defineProperty(event, 'dataTransfer', {
    value: { effectAllowed: 'all', dropEffect: 'none', setData: (k: string, v: string) => { data[k] = v; }, getData: (k: string) => data[k] ?? '' },
  });
  target.dispatchEvent(event);
  return event;
}

const altKey = (target: Element, key: string, alt = true): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, altKey: alt, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement('main');
  document.body.append(root);
  posted = [];
  renderApp(root, model([rec('a'), rec('i1', { state: 'idle' }), rec('b'), rec('c')]), post);
  attachReorder(root, post);
});

describe('attachReorder', () => {
  it('makes cards draggable and idle rows not', () => {
    expect(cards().map((c) => c.getAttribute('draggable'))).toEqual(['true', 'true', 'true']);
    const idleRow = root.querySelector<HTMLElement>('[data-idle-row]');
    expect(idleRow).not.toBeNull();
    expect(idleRow?.getAttribute('draggable')).toBeNull();
  });

  it('posts the full new order after a drop', () => {
    drag('dragstart', card('c'));
    const over = drag('dragover', card('a'));
    drag('drop', card('a'));
    drag('dragend', card('c'));

    expect(over.defaultPrevented).toBe(true);
    expect(posted).toEqual([{ type: 'reorder', ids: ids('c', 'a', 'b') }]);
    // The cards move at once; the host's next model confirms the order.
    expect(shownOrder()).toEqual(['c', 'a', 'b']);
  });

  it('puts a card dragged forward in the place of the card it is dropped on', () => {
    drag('dragstart', card('a'));
    drag('dragover', card('c'));
    drag('drop', card('c'));

    expect(posted).toEqual([{ type: 'reorder', ids: ids('b', 'c', 'a') }]);
  });

  it('accepts a drop on a control inside a card', () => {
    drag('dragstart', card('c'));
    // The card holds no control of its own today; the guard is for any control a card gains.
    const copy = card('a').appendChild(document.createElement('button'));
    drag('dragover', copy);
    drag('drop', copy);

    expect(posted).toEqual([{ type: 'reorder', ids: ids('c', 'a', 'b') }]);
  });

  it('posts nothing for a drop on the dragged card itself', () => {
    drag('dragstart', card('b'));
    const over = drag('dragover', card('b'));
    drag('drop', card('b'));
    drag('dragend', card('b'));

    expect(over.defaultPrevented).toBe(false);
    expect(posted).toEqual([]);
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
  });

  it('posts nothing for a drag that ends outside any card', () => {
    const idleRow = root.querySelector('[data-idle-row]');
    if (!idleRow) throw new Error('no idle row');

    drag('dragstart', card('a'));
    const overIdle = drag('dragover', idleRow);
    drag('drop', idleRow);
    drag('dragend', card('a'));

    expect(overIdle.defaultPrevented).toBe(false);
    expect(posted).toEqual([]);
  });

  it('ignores a drag that did not start on one of its cards', () => {
    const over = drag('dragover', card('a'));
    drag('drop', card('a'));

    expect(over.defaultPrevented).toBe(false);
    expect(posted).toEqual([]);
  });

  it('marks the dragged card and the drop target, and clears both when the drag ends', () => {
    drag('dragstart', card('c'));
    drag('dragenter', card('a'));
    drag('dragover', card('a'));

    expect(card('c').classList.contains('dragging')).toBe(true);
    expect(card('a').classList.contains('drop-target')).toBe(true);

    drag('dragend', card('c'));

    expect(root.querySelectorAll('.dragging, .drop-target')).toHaveLength(0);
  });

  it('survives a model update arriving mid-drag', () => {
    drag('dragstart', card('c'));
    renderApp(root, model([rec('a', { title: 'webshop renamed' }), rec('i1', { state: 'idle' }), rec('b'), rec('c')]), post);
    drag('dragover', card('a'));
    drag('drop', card('a'));

    expect(posted).toEqual([{ type: 'reorder', ids: ids('c', 'a', 'b') }]);
  });

  it('posts nothing when the dragged card left the model mid-drag', () => {
    drag('dragstart', card('c'));
    renderApp(root, model([rec('a'), rec('b')]), post);
    drag('dragover', card('a'));
    drag('drop', card('a'));

    expect(posted).toEqual([]);
  });

  it('moves a focused card with Alt+Arrow', () => {
    card('b').focus();

    const left = altKey(card('b'), 'ArrowLeft');

    expect(left.defaultPrevented).toBe(true);
    expect(posted).toEqual([{ type: 'reorder', ids: ids('b', 'a', 'c') }]);
    expect(shownOrder()).toEqual(['b', 'a', 'c']);
    expect(document.activeElement).toBe(card('b'));

    altKey(card('b'), 'ArrowDown');
    altKey(card('b'), 'ArrowRight');
    altKey(card('b'), 'ArrowUp');

    expect(posted.slice(1)).toEqual([
      { type: 'reorder', ids: ids('a', 'b', 'c') },
      { type: 'reorder', ids: ids('a', 'c', 'b') },
      { type: 'reorder', ids: ids('a', 'b', 'c') },
    ]);
    expect(document.activeElement).toBe(card('b'));
  });

  it('posts nothing for a move past either end, a plain arrow, or a key on a control inside the card', () => {
    card('a').focus();
    altKey(card('a'), 'ArrowLeft');
    altKey(card('a'), 'ArrowUp');
    altKey(card('a'), 'ArrowRight', false);
    // The card holds no control of its own today; the guard is for any control a card gains.
    const copy = card('a').appendChild(document.createElement('button'));
    altKey(copy, 'ArrowRight');
    card('c').focus();
    altKey(card('c'), 'ArrowRight');

    expect(posted).toEqual([]);
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
  });

  it('never moves an idle row', () => {
    const idleRow = root.querySelector<HTMLElement>('[data-idle-row]');
    if (!idleRow) throw new Error('no idle row');

    altKey(idleRow, 'ArrowLeft');

    expect(posted).toEqual([]);
  });
});

describe('grouped cards', () => {
  const draw = (): void => renderApp(root, {
    ...model([rec('a'), rec('b'), rec('c'), rec('d')]),
    others: { count: 2, needsYou: 0, shown: true, groups: [{ key: '/w/api', folder: 'api', ids: ids('c', 'd') }] },
  }, post);

  it('move only within their group, and post that group\'s order', () => {
    draw();
    altKey(card('b'), 'ArrowRight');
    altKey(card('c'), 'ArrowLeft');
    expect(posted).toEqual([]);

    altKey(card('d'), 'ArrowLeft');

    expect(posted).toEqual([{ type: 'reorder', ids: ids('d', 'c') }]);
    expect(shownOrder()).toEqual(['a', 'b', 'd', 'c']);
  });

  it('are not dropped into another group', () => {
    draw();
    drag('dragstart', card('a'));
    drag('dragover', card('c'));
    drag('drop', card('c'));
    expect(posted).toEqual([]);
    expect(shownOrder()).toEqual(['a', 'b', 'c', 'd']);
  });
});
