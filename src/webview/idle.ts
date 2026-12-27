// The idle strip: one counted line pinned to the bottom edge of the view, like a footer. It expands
// upward to plain rows (title, tool logo, age): the stylesheet draws the list above the line, while
// the line stays first in the document so the keyboard reaches it before the rows it opens.
import { fillCount } from '../view/strings';
import { logoBefore, setAge, showHere, titleText } from './card';
import { el, onActivate, showText, uniqueId } from './dom';
import { GroupHead, listed } from './groupHead';
import { syncList } from './keyed';
import type { ViewModel, ViewRecord } from './protocol';

/** What the webview remembers across reloads of its own page; never sent to the host. */
export interface WebviewUiState { idleOpen?: boolean; closedOpen?: boolean }

/** Where that state is kept: the webview state API in the panel, a stub in tests. */
export interface UiStateStore {
  load(): Partial<WebviewUiState> | undefined;
  save(state: WebviewUiState): void;
}

/** The remembered state when `raw` is one, else undefined. */
export function readUiState(raw: unknown): Partial<WebviewUiState> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const state: WebviewUiState = {};
  for (const key of ['idleOpen', 'closedOpen'] as const) {
    const open = (raw as Record<string, unknown>)[key];
    if (typeof open === 'boolean') state[key] = open;
  }
  return Object.keys(state).length === 0 ? undefined : state;
}

class IdleRow {
  readonly element = el('div', 'idle-row');
  private readonly title = el('span', 'idle-title');
  private readonly here = el('span', 'here');
  private readonly age = el('span', 'age');
  /** The tool's logo before the age, made on the first update of a known tool and kept. */
  private logo?: SVGSVGElement;

  constructor(readonly id: string, open: (id: string) => void) {
    this.element.dataset.idleRow = '';
    this.element.dataset.id = id;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'group');
    this.title.id = uniqueId('idle-title');
    this.here.id = uniqueId('idle-here');
    this.element.setAttribute('aria-labelledby', this.title.id);
    this.element.append(this.title, this.here, this.age);
    onActivate(this.element, () => open(this.id));
  }

  update(record: ViewRecord, model: ViewModel): void {
    const title = titleText(record, model.strings);
    showText(this.title, title);
    showHere(this.here, this.element, record, model.strings);
    this.logo ??= logoBefore(this.age, record.source, this.element);
    setAge(this.age, record.stateSince, model.now, model.locale);
  }
}

export class IdleStrip {
  readonly element = el('section', 'idle');
  private readonly toggle = el('button', 'idle-toggle');
  private readonly count = el('span', 'idle-count');
  /** On the folded strip: one of its sessions is the one open here. */
  private readonly here = el('span', 'here');
  private readonly list = el('div', 'idle-list');
  private readonly rows = new Map<string, IdleRow | GroupHead>();
  private open: boolean;

  constructor(
    private readonly ui: UiStateStore | undefined, private readonly openSession: (id: string) => void,
    private readonly switchWindow?: (key: string) => void,
  ) {
    this.open = ui?.load()?.idleOpen === true;
    this.toggle.type = 'button';
    const twisty = el('span', 'twisty');
    twisty.setAttribute('aria-hidden', 'true');
    twisty.textContent = '▸';
    this.toggle.append(twisty, this.count, this.here);
    this.list.id = uniqueId('idle-list');
    this.toggle.setAttribute('aria-controls', this.list.id);
    this.toggle.addEventListener('click', () => {
      this.open = !this.open;
      this.applyOpen();
      this.ui?.save({ ...this.ui.load(), idleOpen: this.open });
    });
    this.element.append(this.toggle, this.list);
    this.applyOpen();
  }

  update(records: ViewRecord[], model: ViewModel): void {
    this.element.hidden = records.length === 0;
    showText(this.count, fillCount(model.strings, 'idle.count', records.length));
    showHere(this.here, this.toggle, { here: records.some((r) => r.here === true) ? true : undefined }, model.strings);
    syncList(this.list, this.rows, listed(records, model.others?.shown === true ? model.others.groups : undefined),
      (item) => (item.head === undefined ? new IdleRow(item.id, this.openSession) : new GroupHead(item.id, this.switchWindow)),
      (view, item) => {
        if (item.head !== undefined) {
          if (view instanceof GroupHead) view.update(item.head, item.count, model.strings);
        } else if (view instanceof IdleRow) view.update(item.record, model);
      });
  }

  private applyOpen(): void {
    this.toggle.setAttribute('aria-expanded', String(this.open));
    this.list.hidden = !this.open;
  }
}
