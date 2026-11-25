// Draws the Sessions view from a model: cards for active sessions, one idle strip, an empty state.
// The same root is updated in place by every later call; see `keyed.ts`.
import { formatAge } from '../model/format';
import { isCard } from '../model/order';
import { fill, stringsLanguage } from '../view/strings';
import { CardView } from './card';
import { el, showText } from './dom';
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
  private readonly cards = new Map<string, CardView>();
  private readonly idle: IdleStrip;

  constructor(post: (m: WebviewMessage) => void, ui: UiStateStore | undefined) {
    this.post = post;
    this.empty.setAttribute('role', 'status');
    this.notice.setAttribute('role', 'status');
    this.idle = new IdleStrip(ui, (id) => this.post({ type: 'open', id }));
    this.element.append(this.notice, this.empty, this.cardList, this.idle.element);
  }

  render(model: ViewModel): void {
    if (this.element.dataset.mode !== model.viewMode) this.element.dataset.mode = model.viewMode;
    // Until the first read, nothing but a quiet loading line: no records is not yet "no sessions".
    const records = model.loaded ? model.records : [];
    const active = records.filter((r) => isCard(r.state));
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
    syncList(this.cardList, this.cards, active, (r) => new CardView(r.id, handlers), (card, r) => card.update(r, model));
    this.idle.update(idle, model);
    // A new card was updated before it was in the page, where its message could not be measured.
    for (const card of this.cards.values()) card.fitMessage();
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
