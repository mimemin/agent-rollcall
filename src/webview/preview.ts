// The hover preview (spec §5.8): a panel inside the view, beside the card, with the session's
// details, its task list, a longer stretch of the last output and three actions. It opens after the
// preview delay of resting the pointer on a card's body (its title, on a card without one), or on
// Space on a focused card, and is updated in place by every model. Only that part opens it: a click
// anywhere on a card opens the session, so the card must stay a click target that nothing covers on
// the way.
// Every text enters through `textContent`; transcript text is untrusted.
import { clampText, formatTokens } from '../model/format';
import { isCard } from '../model/order';
import type { JobStatus, Progress, SessionRecord, TokenTotals } from '../model/sessionRecord';
import { toolInfo } from '../tools/catalog';
import type { StringKey, Strings } from '../view/strings';
import { chipLabel, JOB_KEYS, jobsOf, line, setAge, titleText, tokenFigure } from './card';
import { CopyLabel, el, setAttr, showText, uniqueId } from './dom';
import type { ViewModel, ViewRecord, WebviewMessage } from './protocol';

/** Longest last output the preview holds; it scrolls inside the preview. */
export const MAX_PREVIEW_TEXT = 4000;
/** How long the pointer may be outside both card and preview (crossing the gap) before it closes. */
const CLOSE_GRACE_MS = 150;
/** Space between the card and the preview, and between the preview and the edge of the view. */
const GAP = 6;
const MARGIN = 4;
/** The least height a preview is shortened to so that it fits under or over the part it opened from. */
const MIN_SHORT_HEIGHT = 180;

const CARD = '[data-card]';
/** The part of a card that opens its preview on hover (set by the card: its body, else its title). */
const ZONE = '[data-preview-zone]';
const TOKEN_ROWS: [keyof TokenTotals, StringKey][] = [
  ['input', 'field.input'], ['output', 'field.output'], ['cacheRead', 'field.cacheRead'], ['cacheWrite', 'field.cacheWrite'],
];
const TASK_MARKERS: Record<Progress['items'][number]['status'], string> = { done: '✓', inProgress: '▸', pending: '○' };
const JOB_MARKERS: Record<JobStatus, string> = { running: '▸', done: '✓', failed: '✕', stopped: '■' };

export interface Box { left: number; top: number; right: number; bottom: number }

/** What a preview that has to cover its card keeps clear of. */
export interface KeepClear {
  /** The part of the card where the pointer rests to open the preview. */
  zone?: Box;
  /** The pointer's horizontal position. */
  pointerX?: number;
}

/**
 * Where the preview's top-left corner goes, in the coordinates of `anchor` and `area`: beside the
 * card (right, then left) where there is room, else below or above it, else over it. The result
 * always keeps a preview of `size` inside `area` (less a small margin), as long as it fits at all.
 *
 * A click on a card opens its session, so a preview that has to cover the card leaves the spot the
 * pointer is on clickable. It opens under `zone`, or over it, with `maxHeight` when it has to be
 * shortened for that. In a view too short for either it stands at the end of the view farther from
 * the pointer.
 */
export function placePreview(
  anchor: Box,
  size: { width: number; height: number },
  area: Box,
  clear: KeepClear = {},
): { left: number; top: number; maxHeight?: number } {
  const minX = area.left + MARGIN;
  const maxX = area.right - MARGIN - size.width;
  const minY = area.top + MARGIN;
  const maxY = area.bottom - MARGIN - size.height;
  const clampX = (x: number): number => Math.max(minX, Math.min(x, maxX));
  const clampY = (y: number): number => Math.max(minY, Math.min(y, maxY));

  const right = anchor.right + GAP;
  if (right <= maxX) return { left: right, top: clampY(anchor.top) };
  const left = anchor.left - GAP - size.width;
  if (left >= minX) return { left, top: clampY(anchor.top) };
  const below = anchor.bottom + GAP;
  if (below <= maxY) return { left: clampX(anchor.left), top: below };
  const above = anchor.top - GAP - size.height;
  if (above >= minY) return { left: clampX(anchor.left), top: above };

  const { zone, pointerX } = clear;
  if (zone !== undefined) {
    const under = area.bottom - MARGIN - (zone.bottom + GAP);
    const over = zone.top - GAP - minY;
    const x = clampX(anchor.left);
    if (under >= size.height) return { left: x, top: zone.bottom + GAP };
    if (over >= size.height) return { left: x, top: zone.top - GAP - size.height };
    if (Math.max(under, over) >= MIN_SHORT_HEIGHT) {
      return under >= over ? { left: x, top: zone.bottom + GAP, maxHeight: under } : { left: x, top: minY, maxHeight: over };
    }
  }
  if (pointerX !== undefined) {
    // Over the card, at the end of the view farther from the pointer; the other end if that one still covers it.
    const ends = pointerX < (minX + maxX + size.width) / 2 ? [maxX, minX] : [minX, maxX];
    const free = ends.find((x) => pointerX < x || pointerX > x + size.width);
    if (free !== undefined) return { left: free, top: clampY(anchor.top) };
  }
  return { left: clampX(anchor.left), top: clampY(anchor.top) };
}

interface PreviewHandlers {
  open(id: string): void;
  copyName(id: string): void;
  markSeen(id: string): void;
  close(): void;
}

/** A labelled line of the key/value block. */
function fieldRow(list: HTMLElement, value: HTMLElement): HTMLElement {
  const label = el('dt', 'preview-key');
  value.classList.add('preview-value');
  list.append(label, value);
  return label;
}

/** The preview's DOM: built once, then updated in place for whichever record it shows. */
class PreviewView {
  readonly element = el('section', 'preview');
  id = '';
  private readonly title = el('div', 'preview-title');
  private readonly closeButton = el('button', 'preview-close');
  private readonly fields = el('dl', 'preview-fields');
  private readonly labels = new Map<StringKey, HTMLElement>();
  private readonly stateLabel = el('span', 'preview-state');
  private readonly stateSep = el('span');
  private readonly stateAge = el('span', 'age');
  private readonly tool = el('dd');
  private readonly name = el('dd');
  private readonly peer = el('span', 'preview-peer');
  private readonly peerCopy = el('button', 'copy');
  private readonly peerCopyLabel = new CopyLabel(this.peerCopy);
  private readonly branch = el('span');
  private readonly locationSep = el('span');
  private readonly cwd = el('span', 'preview-path');
  private readonly location = el('dd');
  private readonly model = el('dd');
  private readonly tokens = el('dd', 'preview-figure');
  private readonly context = el('dd', 'preview-figure');
  private readonly tokenTable = el('table', 'preview-tokens');
  private readonly mainHead = el('th', 'preview-token-head');
  private readonly subHead = el('th', 'preview-token-head');
  private readonly tokenCells = new Map<keyof TokenTotals, { label: HTMLElement; main: HTMLElement; sub: HTMLElement }>();
  private readonly tasks = el('section', 'preview-tasks-block');
  private readonly tasksLabel = el('span', 'preview-tasks-label');
  private readonly tasksCount = el('span', 'preview-tasks-count');
  private readonly taskList = el('ol', 'preview-tasks');
  private taskSignature = '';
  private readonly jobs = el('section', 'preview-jobs-block');
  private readonly jobsLabel = el('div', 'preview-tasks-heading preview-jobs-label');
  private readonly jobList = el('ol', 'preview-jobs');
  private jobSignature = '';
  /** The age of each listed command: counted from its start while it runs, from its end after. */
  private jobAges: { age: HTMLElement; sep: HTMLElement; since: number | undefined }[] = [];
  private readonly output = el('div', 'preview-output');
  private readonly openButton = el('button', 'preview-action');
  private readonly copyButton = el('button', 'preview-action');
  private readonly copyButtonLabel = new CopyLabel(this.copyButton, true);
  private readonly seenButton = el('button', 'preview-action');

  constructor(handlers: PreviewHandlers) {
    const preview = this.element;
    preview.setAttribute('role', 'dialog');
    preview.tabIndex = -1;
    this.title.id = uniqueId('preview-title');
    preview.setAttribute('aria-labelledby', this.title.id);

    const header = el('div', 'preview-header');
    this.closeButton.type = 'button';
    this.closeButton.textContent = '×';
    this.closeButton.addEventListener('click', () => handlers.close());
    header.append(this.title, this.closeButton);

    const state = el('dd');
    state.append(this.stateLabel, this.stateSep, this.stateAge);
    this.peerCopy.type = 'button';
    this.peerCopy.textContent = '⧉';
    this.peerCopy.addEventListener('click', () => {
      handlers.copyName(this.id);
      this.peerCopyLabel.acknowledge();
    });
    this.name.append(this.peer, this.peerCopy);
    this.cwd.dataset.field = 'cwd';
    this.location.append(this.branch, this.locationSep, this.cwd);
    const rows: [StringKey, HTMLElement][] = [
      ['field.state', state], ['field.tool', this.tool], ['field.name', this.name], ['field.location', this.location],
      ['field.model', this.model], ['field.tokens', this.tokens], ['field.context', this.context],
    ];
    for (const [key, value] of rows) this.labels.set(key, fieldRow(this.fields, value));

    const head = el('thead');
    const headRow = el('tr');
    const corner = el('td', 'preview-token-corner');
    for (const th of [this.mainHead, this.subHead]) th.setAttribute('scope', 'col');
    headRow.append(corner, this.mainHead, this.subHead);
    head.append(headRow);
    const body = el('tbody');
    for (const [part] of TOKEN_ROWS) {
      const label = el('th', 'preview-token-label');
      label.setAttribute('scope', 'row');
      const cells = { label, main: el('td', 'preview-token-value'), sub: el('td', 'preview-token-value') };
      const row = el('tr');
      row.append(cells.label, cells.main, cells.sub);
      body.append(row);
      this.tokenCells.set(part, cells);
    }
    this.tokenTable.append(head, body);

    const tasksHeading = el('div', 'preview-tasks-heading');
    tasksHeading.append(this.tasksLabel, this.tasksCount);
    this.tasks.append(tasksHeading, this.taskList);

    const content = el('div', 'preview-body');
    this.jobs.append(this.jobsLabel, this.jobList);
    content.append(this.fields, this.tokenTable, this.tasks, this.jobs, this.output);

    const footer = el('div', 'preview-footer');
    for (const button of [this.openButton, this.copyButton, this.seenButton]) button.type = 'button';
    this.openButton.addEventListener('click', () => handlers.open(this.id));
    this.copyButton.addEventListener('click', () => {
      handlers.copyName(this.id);
      this.copyButtonLabel.acknowledge();
    });
    this.seenButton.addEventListener('click', () => handlers.markSeen(this.id));
    footer.append(this.openButton, this.copyButton, this.seenButton);

    preview.append(header, content, footer);
  }

  update(record: ViewRecord, model: ViewModel): void {
    const { strings, locale, now } = model;
    const unknown = strings['field.unknown'];
    this.id = record.id;
    if (this.element.dataset.state !== record.state) this.element.dataset.state = record.state;
    showText(this.title, titleText(record, strings));
    this.title.classList.toggle('unknown', line(record.title) === undefined);
    for (const [key, label] of this.labels) showText(label, strings[key]);
    setAttr(this.closeButton, 'aria-label', strings['preview.close']);
    setAttr(this.closeButton, 'title', strings['preview.close']);

    showText(this.stateLabel, chipLabel(record, strings));
    setAge(this.stateAge, record.stateSince, now, locale);
    showText(this.stateSep, this.stateAge.hidden ? undefined : ' · ');

    // The tool row is left out for a tool not in the catalog; such a record keeps the peer-name row.
    const info = toolInfo(record.source);
    showText(this.tool, info?.name);
    this.showRow('field.tool', this.tool, info !== undefined);

    // A tool without peer names has no name row and no copy control.
    const peerNames = info?.peerNames !== false;
    this.showRow('field.name', this.name, peerNames);
    const peer = peerNames ? line(record.peerName) : undefined;
    showText(this.peer, peer ?? unknown);
    this.peer.classList.toggle('unknown', peer === undefined);
    this.peerCopy.hidden = peer === undefined;
    this.peerCopyLabel.set(strings['action.copyName'], strings['action.copied']);

    const branch = line(record.branch);
    const cwd = line(record.cwd);
    showText(this.branch, branch ?? (cwd === undefined ? unknown : undefined));
    showText(this.locationSep, branch !== undefined && cwd !== undefined ? ' · ' : undefined);
    showText(this.cwd, cwd);
    this.location.classList.toggle('unknown', branch === undefined && cwd === undefined);

    const modelEffort = [line(record.model), line(record.effort)].filter((part) => part !== undefined).join(' · ');
    this.setValue(this.model, modelEffort || undefined, unknown);

    this.updateTokens(record, strings, locale, info?.subagents !== false);
    this.updateTasks(record.progress, strings);
    this.updateJobs(record, model);

    const loading = record.loading === true;
    this.output.classList.toggle('quiet', loading);
    let output: string | undefined;
    if (loading) output = strings['card.loading'];
    else if (record.lastOutput !== undefined) output = clampText(record.lastOutput, MAX_PREVIEW_TEXT).trim();
    showText(this.output, output);

    showText(this.openButton, record.openLabel ?? strings['action.open']);
    setAttr(this.openButton, 'title', record.canOpen ? undefined : record.cannotOpenReason);
    this.copyButtonLabel.set(strings['action.copyName'], strings['action.copied']);
    this.copyButton.hidden = peer === undefined;
    showText(this.seenButton, strings['action.markSeen']);
  }

  /** Shows or hides a whole row of the key/value block, its label included. */
  private showRow(key: StringKey, value: HTMLElement, shown: boolean): void {
    const label = this.labels.get(key);
    if (label !== undefined) label.hidden = !shown;
    value.hidden = !shown;
  }

  private setValue(element: HTMLElement, text: string | undefined, unknown: string): void {
    showText(element, text ?? unknown);
    element.hidden = false;
    element.classList.toggle('unknown', text === undefined);
  }

  /** `subagentColumn` is false for a tool without subagents: the table then has no subagent column. */
  private updateTokens(record: SessionRecord, strings: Strings, locale: string, subagentColumn: boolean): void {
    const unknown = strings['field.unknown'];
    const tokens = record.loading === true ? undefined : record.tokens;
    const figure = tokenFigure(record, locale);
    this.setValue(this.tokens, figure && (figure.partial ? `${figure.text} · ${strings['tokens.partial']}` : figure.text), unknown);
    const context = tokens?.contextSize;
    this.setValue(this.context, context === undefined ? undefined : formatTokens(context, locale), unknown);

    this.tokenTable.hidden = tokens === undefined;
    if (tokens === undefined) return;
    showText(this.mainHead, strings['field.main']);
    showText(this.subHead, subagentColumn ? strings['field.subagents'] : undefined);
    const subagents = tokens.subagents;
    for (const [part, key] of TOKEN_ROWS) {
      const cells = this.tokenCells.get(part);
      if (cells === undefined) continue;
      showText(cells.label, strings[key]);
      showText(cells.main, formatTokens(tokens.main[part], locale));
      if (!subagentColumn) {
        showText(cells.sub, undefined);
        continue;
      }
      // The subagent lines stay unknown until every subagent transcript has been counted.
      showText(cells.sub, subagents === undefined ? unknown : formatTokens(subagents[part], locale));
      cells.sub.classList.toggle('unknown', subagents === undefined);
    }
  }

  private updateJobs(record: SessionRecord, model: ViewModel): void {
    const { strings, locale, now } = model;
    const jobs = jobsOf(record);
    this.jobs.hidden = jobs.length === 0;
    if (jobs.length === 0) return;
    showText(this.jobsLabel, strings['field.jobs']);
    const items = jobs.map((job) => ({
      status: job.status,
      // The session's own description of the command; the command line is never shown.
      label: line(job.label) ?? strings['job.unnamed'],
      state: strings[JOB_KEYS[job.status]],
      since: job.status === 'running' ? job.startedAt : job.endedAt,
    }));
    const signature = JSON.stringify(items);
    if (signature !== this.jobSignature) {
      this.jobSignature = signature;
      this.jobAges = [];
      this.jobList.replaceChildren(...items.map((item) => {
        const li = el('li', 'job');
        li.dataset.status = item.status;
        const marker = el('span', 'task-marker');
        marker.setAttribute('aria-hidden', 'true');
        marker.textContent = JOB_MARKERS[item.status];
        const label = el('span', 'job-label');
        label.textContent = item.label;
        const state = el('span', 'job-state');
        const word = el('span');
        word.textContent = item.state;
        const sep = el('span');
        const age = el('span', 'age');
        state.append(word, sep, age);
        this.jobAges.push({ age, sep, since: item.since });
        li.append(marker, label, state);
        return li;
      }));
    }
    for (const entry of this.jobAges) {
      setAge(entry.age, entry.since, now, locale);
      showText(entry.sep, entry.age.hidden ? undefined : ' · ');
    }
  }

  private updateTasks(progress: Progress | undefined, strings: Strings): void {
    const known = progress !== undefined && Number.isFinite(progress.done) && Number.isFinite(progress.total) && progress.total > 0;
    this.tasks.hidden = !known;
    if (!known) return;
    showText(this.tasksLabel, strings['field.tasks']);
    showText(this.tasksCount, `${progress.done}/${progress.total}`);
    const items = progress.items.map((item) => ({ status: item.status, label: line(item.label) ?? strings['field.unknown'] }));
    const signature = JSON.stringify(items);
    this.taskList.hidden = items.length === 0;
    if (signature === this.taskSignature) return;
    this.taskSignature = signature;
    this.taskList.replaceChildren(...items.map((item) => {
      const li = el('li', 'task');
      li.dataset.status = item.status;
      if (item.status === 'inProgress') li.setAttribute('aria-current', 'step');
      const marker = el('span', 'task-marker');
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = TASK_MARKERS[item.status];
      const label = el('span', 'task-label');
      label.textContent = item.label;
      li.append(marker, label);
      return li;
    }));
  }
}

export interface PreviewController {
  /** Call after every model: updates the open preview in place, or closes it when its card is gone. */
  update(): void;
}

/**
 * Adds the hover preview to `root`. `getRecord` and `model` read the current model; the preview posts
 * `open`, `copyName` and `markSeen` through `post`. Listeners sit on `root` (and Escape on its
 * document), so cards added by later models take part.
 */
export function attachPreview(
  root: HTMLElement,
  getRecord: (id: string) => ViewRecord | undefined,
  model: () => ViewModel | undefined,
  post: (m: WebviewMessage) => void,
): PreviewController {
  const view = new PreviewView({
    open: (id) => { post({ type: 'open', id }); dismiss(); },
    copyName: (id) => post({ type: 'copyName', id }),
    markSeen: (id) => post({ type: 'markSeen', id }),
    close: () => dismiss(),
  });
  const preview = view.element;
  /** The card the open preview belongs to, and how it was opened. */
  let anchor: HTMLElement | undefined;
  let mode: 'hover' | 'keyboard' | undefined;
  /** The zone the pointer rests on while the delay runs. */
  let pending: HTMLElement | undefined;
  /** Set by a close the user asked for, until the pointer is next seen: see `dismiss`. */
  let justDismissed = false;
  /** The zone the pointer was found on right after such a close; it opens nothing until the pointer leaves it. */
  let ignored: HTMLElement | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where the pointer last was, so a preview that must cover its card leaves that spot clickable. */
  let pointerX: number | undefined;
  /** The pointer's position when the open preview opened: frozen, so a redraw never moves it to the other end. */
  let placedAt: number | undefined;

  const cardOf = (target: EventTarget | null): HTMLElement | undefined => {
    if (!(target instanceof Element) || preview.contains(target)) return undefined;
    const card = target.closest<HTMLElement>(CARD);
    return card !== null && root.contains(card) ? card : undefined;
  };
  /** The zone under `target`, when it belongs to a card in the view. */
  const zoneOf = (target: EventTarget | null): HTMLElement | undefined => {
    const zone = target instanceof Element ? target.closest<HTMLElement>(ZONE) : null;
    return zone !== null && cardOf(zone) !== undefined ? zone : undefined;
  };
  const within = (node: EventTarget | null): boolean =>
    node instanceof Node && (preview.contains(node) || (anchor?.contains(node) ?? false));

  const cancelOpen = (): void => {
    clearTimeout(openTimer);
    openTimer = undefined;
    pending = undefined;
  };
  const cancelClose = (): void => {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  };

  function position(): void {
    if (anchor === undefined) return;
    const frame = root.getBoundingClientRect();
    const area = {
      left: frame.left + root.clientLeft,
      top: frame.top + root.clientTop,
      right: frame.left + root.clientLeft + root.clientWidth,
      bottom: frame.top + root.clientTop + root.clientHeight,
    };
    preview.style.setProperty('max-width', `${Math.max(0, area.right - area.left - 2 * MARGIN)}px`);
    preview.style.setProperty('max-height', `${Math.max(0, area.bottom - area.top - 2 * MARGIN)}px`);
    const box = preview.getBoundingClientRect();
    const zone = anchor.querySelector(ZONE)?.getBoundingClientRect();
    const place = placePreview(anchor.getBoundingClientRect(), { width: box.width, height: box.height }, area, { zone, pointerX: placedAt });
    if (place.maxHeight !== undefined) preview.style.setProperty('max-height', `${Math.floor(place.maxHeight)}px`);
    preview.style.setProperty('left', `${Math.round(place.left - area.left + root.scrollLeft)}px`);
    preview.style.setProperty('top', `${Math.round(place.top - area.top + root.scrollTop)}px`);
  }

  function open(card: HTMLElement, how: 'hover' | 'keyboard'): void {
    const id = card.dataset.id;
    const record = id === undefined ? undefined : getRecord(id);
    const current = model();
    cancelOpen();
    cancelClose();
    if (record === undefined || current === undefined || !isCard(record.state)) return;
    anchor = card;
    mode = how;
    placedAt = how === 'hover' ? pointerX : undefined;
    view.update(record, current);
    if (preview.parentElement !== root) root.append(preview);
    position();
    if (how === 'keyboard') preview.focus({ preventScroll: true });
  }

  /** Closes the preview; focus inside it goes back to its card. */
  function close(): void {
    cancelClose();
    if (anchor === undefined) return;
    const card = anchor;
    const focusInside = preview.contains(document.activeElement);
    anchor = undefined;
    mode = undefined;
    preview.remove();
    if (focusInside && card.isConnected) card.focus({ preventScroll: true });
  }

  /**
   * A close the user asked for (the close button, Escape, an action that leaves the view). The
   * preview was under the pointer, so the pointer is likely to be found on a zone next; that zone
   * must not bring the preview straight back.
   */
  function dismiss(): void {
    const wasOpen = anchor !== undefined;
    close();
    if (wasOpen) justDismissed = true;
  }

  const scheduleClose = (): void => {
    if (closeTimer !== undefined) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (mode === 'hover') close();
    }, CLOSE_GRACE_MS);
  };

  const scheduleOpen = (zone: HTMLElement): void => {
    cancelOpen();
    pending = zone;
    openTimer = setTimeout(() => {
      openTimer = undefined;
      const card = pending === undefined ? undefined : cardOf(pending);
      pending = undefined;
      if (card !== undefined && mode !== 'keyboard') open(card, 'hover');
    }, model()?.previewDelayMs ?? 0);
  };

  root.addEventListener('mousemove', (event) => {
    if (!preview.contains(event.target as Node | null)) pointerX = event.clientX;
  });

  root.addEventListener('mouseover', (event) => {
    if (!preview.contains(event.target as Node | null)) pointerX = event.clientX;
    if (anchor !== undefined && within(event.target)) cancelClose();
    const zone = zoneOf(event.target);
    if (justDismissed) {
      justDismissed = false;
      ignored = zone;
    }
    if (zone === undefined || zone === ignored || zone === pending || mode === 'keyboard') return;
    if (cardOf(zone) === anchor) return;
    scheduleOpen(zone);
  });

  root.addEventListener('mouseout', (event) => {
    const to = event.relatedTarget;
    if (pending !== undefined && !(to instanceof Node && pending.contains(to))) cancelOpen();
    if (ignored !== undefined && !(to instanceof Node && ignored.contains(to))) ignored = undefined;
    if (mode === 'hover' && !within(to)) scheduleClose();
  });

  root.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const card = cardOf(event.target);
    if (card === undefined || card !== event.target) return;
    event.preventDefault();
    event.stopPropagation();
    open(card, 'keyboard');
  });

  root.ownerDocument.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || anchor === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });

  // A keyboard-opened preview closes once focus has settled outside both the card and the preview.
  root.addEventListener('focusout', () => {
    if (mode !== 'keyboard') return;
    setTimeout(() => {
      if (mode === 'keyboard' && !within(document.activeElement)) close();
    }, 0);
  });

  root.addEventListener('dragstart', () => {
    cancelOpen();
    close();
  });
  root.addEventListener('scroll', position);
  root.ownerDocument.defaultView?.addEventListener('resize', position);

  return {
    update(): void {
      if (pending !== undefined && !pending.isConnected) cancelOpen();
      if (anchor === undefined) return;
      const id = anchor.dataset.id;
      const record = id === undefined ? undefined : getRecord(id);
      const current = model();
      if (record === undefined || current === undefined || !isCard(record.state) || !anchor.isConnected) {
        close();
        return;
      }
      view.update(record, current);
      position();
    },
  };
}
