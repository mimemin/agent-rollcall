// The closed sessions: one counted line at the foot, folded until asked for, so a folder not worked in for a
// while does not open onto a row of old cards. A row opens its session as its card did, × forgets that one and
// "Remove all" forgets every one. A session cut off in the middle of its work is not here: it stays a card.
import { fillCount } from '../view/strings';
import { logoBefore, setAge, showHere, titleText } from './card';
import { el, onActivate, setAttr, showText, uniqueId } from './dom';
import type { UiStateStore } from './idle';
import { syncList } from './keyed';
import type { ViewModel, ViewRecord } from './protocol';

/** True for a closed session that goes to the line instead of a card. */
export const isFolded = (record: ViewRecord): boolean => record.state === 'closed' && record.interrupted !== true;

class ClosedRow {
  readonly element = el('div', 'closed-row');
  private readonly title = el('span', 'closed-title');
  private readonly here = el('span', 'here');
  private readonly age = el('span', 'age');
  private readonly remove = el('button', 'dismiss');
  private logo?: SVGSVGElement;

  constructor(readonly id: string, handlers: { open(id: string): void; dismiss(id: string): void }) {
    this.element.dataset.id = id;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'group');
    this.title.id = uniqueId('closed-title');
    this.element.setAttribute('aria-labelledby', this.title.id);
    this.here.id = uniqueId('closed-here');
    // Every × reads alike: each says which session it removes.
    this.remove.setAttribute('aria-describedby', this.title.id);
    this.remove.type = 'button';
    this.remove.textContent = '×';
    this.remove.addEventListener('click', () => handlers.dismiss(this.id));
    this.element.append(this.title, this.here, this.age, this.remove);
    onActivate(this.element, () => handlers.open(this.id));
  }

  update(record: ViewRecord, model: ViewModel): void {
    showText(this.title, titleText(record, model.strings));
    showHere(this.here, this.element, record, model.strings);
    this.logo ??= logoBefore(this.age, record.source, this.element);
    setAge(this.age, record.stateSince, model.now, model.locale);
    setAttr(this.remove, 'aria-label', model.strings['closed.remove']);
    setAttr(this.remove, 'title', model.strings['closed.remove']);
  }
}

export class ClosedStrip {
  readonly element = el('section', 'closed');
  private readonly toggle = el('button', 'closed-toggle');
  private readonly count = el('span', 'closed-count');
  private readonly removeAll = el('button', 'closed-remove-all');
  private readonly list = el('div', 'closed-list');
  private readonly rows = new Map<string, ClosedRow>();
  private ids: string[] = [];
  private open: boolean;

  constructor(
    private readonly ui: UiStateStore | undefined,
    private readonly handlers: { open(id: string): void; dismiss(id: string): void },
  ) {
    this.open = ui?.load()?.closedOpen === true;
    this.toggle.type = 'button';
    const twisty = el('span', 'twisty');
    twisty.setAttribute('aria-hidden', 'true');
    twisty.textContent = '▸';
    this.toggle.append(twisty, this.count);
    this.list.id = uniqueId('closed-list');
    this.toggle.setAttribute('aria-controls', this.list.id);
    this.toggle.addEventListener('click', () => {
      this.open = !this.open;
      this.applyOpen();
      this.ui?.save({ ...this.ui.load(), closedOpen: this.open });
    });
    this.removeAll.type = 'button';
    this.removeAll.addEventListener('click', () => {
      for (const id of this.ids) this.handlers.dismiss(id);
    });
    const head = el('div', 'closed-head');
    head.append(this.toggle, this.removeAll);
    this.element.append(head, this.list);
    this.applyOpen();
  }

  update(records: ViewRecord[], model: ViewModel): void {
    this.element.hidden = records.length === 0;
    this.ids = records.map((r) => r.id);
    showText(this.count, fillCount(model.strings, 'closed.count', records.length));
    showText(this.removeAll, model.strings['closed.removeAll']);
    const focused = document.activeElement;
    const at = [...this.list.children].findIndex((row) => row.contains(focused));
    syncList(this.list, this.rows, records, (r) => new ClosedRow(r.id, this.handlers), (row, r) => row.update(r, model));
    // The row under the focus was removed: the one now in its place takes it, else the line.
    if (at >= 0 && !this.list.contains(document.activeElement)) {
      const next = this.list.children.item(Math.min(at, this.list.children.length - 1));
      (next instanceof HTMLElement ? next : this.toggle).focus({ preventScroll: true });
    }
  }

  private applyOpen(): void {
    this.toggle.setAttribute('aria-expanded', String(this.open));
    this.list.hidden = !this.open;
  }
}
