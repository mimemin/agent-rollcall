// Draws the Sessions view from a model: cards for active sessions, one idle strip, an empty state.
// The same root is updated in place by every later call; see `keyed.ts`.
import { formatAge } from '../model/format';
import { isCard } from '../model/order';
import { fill, fillCount, stringsLanguage } from '../view/strings';
import { CardView } from './card';
import { ClosedStrip, isFolded } from './closedStrip';
import { el, showText } from './dom';
import { GroupHead, listed, setGroup } from './groupHead';
import { IdleStrip, type UiStateStore } from './idle';
import { syncList } from './keyed';
import type { ViewModel, WebviewMessage } from './protocol';

export { MAX_CARD_TEXT } from './card';
export { readUiState, type UiStateStore, type WebviewUiState } from './idle';

class AppView {
  readonly element = el('div', 'view');
  post: (m: WebviewMessage) => void;
  /** A tool whose files held a shape this build does not know: said once, above everything, while it lasts. */
  private readonly notice = el('p', 'notice');
  private readonly empty = el('p', 'empty');
  private readonly cardList = el('div', 'cards');
  private readonly cards = new Map<string, CardView | GroupHead>();
  /** What the window does not list: the sessions of other windows, and the button that lists them too. */
  private readonly others = el('div', 'others');
  private readonly othersText = el('span', 'others-text');
  private readonly othersToggle = el('button', 'others-toggle');
  private othersShown = false;
  /** Pinned to the bottom edge, so the line about other windows stays in view however many cards there are. */
  private readonly foot = el('div', 'foot');
  private readonly idle: IdleStrip;
  private readonly closed: ClosedStrip;

  constructor(post: (m: WebviewMessage) => void, ui: UiStateStore | undefined) {
    this.post = post;
    this.empty.setAttribute('role', 'status');
    this.notice.setAttribute('role', 'status');
    this.idle = new IdleStrip(ui, (id) => this.post({ type: 'open', id }), (key) => this.post({ type: 'switchWindow', key }));
    this.closed = new ClosedStrip(ui, {
      open: (id) => this.post({ type: 'open', id }),
      dismiss: (id) => this.post({ type: 'dismiss', id }),
    });
    this.othersToggle.type = 'button';
    this.othersToggle.addEventListener('click', () => this.post({ type: 'showOthers', value: !this.othersShown }));
    this.others.append(this.othersText, this.othersToggle);
    this.foot.append(this.others, this.closed.element, this.idle.element);
    this.element.append(this.notice, this.empty, this.cardList, this.foot);
  }

  render(model: ViewModel): void {
    if (this.element.dataset.mode !== model.viewMode) this.element.dataset.mode = model.viewMode;
    // Until the first read, nothing but a quiet loading line: no records is not yet "no sessions".
    const records = model.loaded ? model.records : [];
    const active = records.filter((r) => isCard(r.state) && !isFolded(r));
    const idle = records.filter((r) => !isCard(r.state));

    const notices: unknown = model.notices;
    showText(this.notice, Array.isArray(notices) ? notices.filter((n): n is string => typeof n === 'string').join(' ') : undefined);
    showText(this.empty, emptyText(model, active.length));
    this.empty.classList.toggle('quiet', !model.loaded);
    this.cardList.hidden = active.length === 0;

    const handlers = {
      open: (id: string) => this.post({ type: 'open', id }),
      dismiss: (id: string) => this.post({ type: 'dismiss', id }),
    };
    const groups = model.others?.shown === true ? model.others.groups : undefined;
    syncList(this.cardList, this.cards, listed(active, groups),
      (item) => (item.head === undefined ? new CardView(item.id, handlers)
        : new GroupHead(item.id, (key) => this.post({ type: 'switchWindow', key }))),
      (view, item) => {
        if (item.head !== undefined) {
          if (view instanceof GroupHead) view.update(item.head, item.count, model.strings);
        } else if (view instanceof CardView) {
          view.update(item.record, model);
          setGroup(view.element, item.group);
        }
      });
    this.idle.update(idle, model);
    const inClosed = this.closed.element.contains(document.activeElement);
    // A session still being read may turn out to be interrupted: it is listed once that is known.
    this.closed.update(records.filter((r) => isFolded(r) && r.loading !== true), model);
    this.drawOthers(model);
    this.foot.hidden = this.others.hidden && this.closed.element.hidden && this.idle.element.hidden;
    // A new card was updated before it was in the page, where its message could not be measured.
    for (const view of this.cards.values()) if (view instanceof CardView) view.fitMessage();
    // The line of closed sessions went away with the focus in it: the idle line takes it, else the first card.
    if (inClosed && this.closed.element.hidden) {
      const next = this.idle.element.hidden ? this.cardList.querySelector<HTMLElement>('[data-card]')
        : this.idle.element.querySelector<HTMLElement>('.idle-toggle');
      next?.focus({ preventScroll: true });
    }
  }

  private drawOthers(model: ViewModel): void {
    const others = model.loaded ? model.others : undefined;
    this.others.hidden = others === undefined;
    if (others === undefined) return;
    this.othersShown = others.shown;
    const { strings } = model;
    const count = fillCount(strings, 'others.count', others.count);
    showText(this.othersText, others.shown ? strings['others.shown']
      : others.needsYou > 0 ? `${count} · ${fillCount(strings, 'summary.needsYou', others.needsYou)}` : count);
    showText(this.othersToggle, strings[others.shown ? 'others.hide' : 'others.show']);
  }
}

/**
 * The line shown where the cards would be, or undefined when there are cards (`activeCount` of them).
 * With idle sessions only it says that none is active: the idle line is pinned to the bottom edge,
 * and the space above it would otherwise be blank. With no record: every tool off says so; else no data
 * folder found names the tools looked for, joined with "or" in the language of the strings.
 */
function emptyText(model: ViewModel, activeCount: number): string | undefined {
  if (!model.loaded) return model.strings['card.loading'];
  if (activeCount > 0) return undefined;
  if (model.records.length > 0) return model.strings['empty.noActive'];
  // Sessions there are, in other windows: what was found on the machine is not in question.
  if (model.others !== undefined && !model.others.shown) return model.strings['empty.noneHere'];
  if (model.lookedFor.length === 0) return model.strings['empty.noTools'];
  if (model.homeFound) return model.strings['empty.none'];
  const names = new Intl.ListFormat(stringsLanguage(model.locale), { style: 'long', type: 'disjunction' }).format(model.lookedFor);
  return fill(model.strings['empty.noHome'], names);
}

const apps = new WeakMap<HTMLElement, AppView>();

/**
 * Draws `model` into `root`. The first call builds the view; later calls update it in place, keeping
 * the node of every record id still listed. `ui` keeps the idle strip open or closed across reloads.
 */
export function renderApp(root: HTMLElement, model: ViewModel, post: (m: WebviewMessage) => void, ui?: UiStateStore): void {
  let app = apps.get(root);
  if (app === undefined) {
    app = new AppView(post, ui);
    apps.set(root, app);
    root.replaceChildren(app.element);
  }
  app.post = post;
  app.render(model);
}

/** Rewrites every age under `root` for the time `now`; the webview calls it on a timer between models. */
export function tickAges(root: HTMLElement, now: number, locale: string): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-since]')) {
    const since = Number(element.dataset.since);
    if (!Number.isFinite(since)) continue;
    const text = formatAge(now - since, locale);
    if (element.textContent !== text) element.textContent = text;
  }
}
