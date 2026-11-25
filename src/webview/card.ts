// One session card: built once per record id, then updated in place so focus and hover survive.
import { clampStart, clampText, formatAge, formatTokens, stripControl } from '../model/format';
import type { BackgroundJob, JobStatus, SessionRecord, TokenTotals } from '../model/sessionRecord';
import { cardModel, toolInfo } from '../tools/catalog';
import { fillCount, type StringKey, type Strings } from '../view/strings';
import { el, onActivate, setAttr, showText, uniqueId } from './dom';
import { fitTail, type Fitted } from './fitText';
import type { ViewModel, ViewRecord } from './protocol';
import { toolLogo } from './toolLogo';

/** Longest last output a card holds; the card shows the last sentences of it that fit its lines (`fitText.ts`). */
export const MAX_CARD_TEXT = 600;
/** Longest title, lead line or footer value a card holds. */
const MAX_LINE = 300;

/** What fits each card's message window again when its size changes; a card whose window has no size yet waits for one. */
const refits = new WeakMap<Element, () => void>();
const resized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver((entries) => {
  for (const entry of entries) {
    if (entry.target.isConnected) refits.get(entry.target)?.();
    else resized?.unobserve(entry.target);
  }
});

const STATE_KEYS: Record<SessionRecord['state'], StringKey> = {
  working: 'state.working',
  waitingOnSubagents: 'state.waitingOnSubagents',
  waitingOnBackground: 'state.waitingOnBackground',
  waitingForYou: 'state.waitingForYou',
  yourTurn: 'state.yourTurn',
  unanswered: 'state.unanswered',
  idle: 'state.idle',
  closed: 'state.closed',
};

/** The word for each state of a background command. */
export const JOB_KEYS: Record<JobStatus, StringKey> = {
  running: 'job.running', done: 'job.done', failed: 'job.failed', stopped: 'job.stopped',
};
/** The order a card counts them in: what went wrong first, then what still runs. */
const JOB_ORDER: readonly JobStatus[] = ['failed', 'running', 'stopped', 'done'];

/** The well-formed background commands of a record; the list crossed a message boundary. */
export function jobsOf(record: SessionRecord): BackgroundJob[] {
  const jobs: unknown = record.jobs;
  if (!Array.isArray(jobs)) return [];
  return jobs.filter((job: unknown): job is BackgroundJob => typeof job === 'object' && job !== null
    && JOB_ORDER.includes((job as { status?: unknown }).status as JobStatus));
}

/** A line of untrusted text without control characters and line breaks, bounded; blank counts as unknown. */
export function line(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const clean = stripControl(text).replace(/\s+/g, ' ').trim();
  return clean === '' ? undefined : clampStart(clean, MAX_LINE);
}

/** The chip text: the state, plus '· question' on a your-turn question and the subagent count where it matters. */
export function chipLabel(record: SessionRecord, strings: Strings): string {
  if (record.state === 'closed' && record.interrupted === true) return strings['state.interrupted'];
  const state = strings[STATE_KEYS[record.state]];
  if (record.state === 'yourTurn' && record.endsWithQuestion) return `${state} · ${strings['state.question']}`;
  if (record.state === 'working' && record.activeSubagents > 0) {
    return `${state} · ${fillCount(strings, 'subagents.count', record.activeSubagents)}`;
  }
  if (record.state === 'waitingOnSubagents' && record.activeSubagents > 0) return `${state} · ${record.activeSubagents}`;
  return state;
}

/**
 * The "open here" mark of a card, an idle row or the folded idle line. What shows is the title's colour, which the
 * stylesheet takes from the owner's class; the mark itself is words for assistive technology only, there while this
 * window has the session open.
 */
export function showHere(mark: HTMLElement, owner: HTMLElement, record: Pick<ViewRecord, 'here'>, strings: Strings): void {
  const here = record.here === true;
  owner.classList.toggle('open-here', here);
  mark.hidden = !here;
  showText(mark, here ? strings['card.here'] : '');
  // A mark inside a button is read with it; one with an id of its own describes its owner.
  if (mark.id !== '') setAttr(owner, 'aria-describedby', here ? mark.id : undefined);
}

/** The title, or the word for unknown. */
export function titleText(record: SessionRecord, strings: Strings): string {
  return line(record.title) ?? strings['field.unknown'];
}

type Wait = NonNullable<SessionRecord['waits']>[number];

/** The well-formed entries of what the record waits on; the list crossed a message boundary. */
function waitsOf(record: SessionRecord): Wait[] {
  const waits: unknown = record.waits;
  return Array.isArray(waits) ? waits.filter((wait: unknown): wait is Wait => typeof wait === 'object' && wait !== null) : [];
}

/** The oldest work the card waits on, by name, and how many more there are. */
function waitText(record: SessionRecord, waits: Wait[], strings: Strings): string {
  const first = waits[0];
  const name = line(first?.label) ?? strings[record.state === 'waitingOnSubagents' ? 'wait.subagent' : 'wait.command'];
  return waits.length > 1 ? `${name} +${waits.length - 1}` : name;
}

/** What leads the output: what a waiting session waits for, what a working session is doing. */
function leadText(record: SessionRecord, strings: Strings): string | undefined {
  if (record.state === 'waitingForYou') return line(record.stateDetail);
  if (record.state === 'working') return line(record.activity);
  const waits = waitsOf(record);
  return waits.length > 0 ? waitText(record, waits, strings) : undefined;
}

const sum = (t: TokenTotals): number => t.input + t.output + t.cacheRead + t.cacheWrite;

/**
 * One figure: main + subagents, or the main total and '+' while the subagents are not counted; none while
 * loading. A tool without subagents has the main total, never partial.
 */
export function tokenFigure(record: SessionRecord, locale: string): { text: string; partial: boolean } | undefined {
  const tokens = record.tokens;
  if (tokens === undefined || record.loading === true) return undefined;
  if (toolInfo(record.source)?.subagents === false) return { text: formatTokens(sum(tokens.main), locale), partial: false };
  if (tokens.subagents === undefined) return { text: `${formatTokens(sum(tokens.main), locale)}+`, partial: true };
  return { text: formatTokens(sum(tokens.main) + sum(tokens.subagents), locale), partial: false };
}

/**
 * Puts the logo of `source`'s tool in front of `age`, adds it to the end of `group`'s label so the tool is
 * announced after what labels the group already, and returns it. Draws nothing and leaves the label alone
 * for a tool not in the catalog.
 */
export function logoBefore(age: HTMLElement, source: string, group: HTMLElement): SVGSVGElement | undefined {
  const info = toolInfo(source);
  if (info === undefined) return undefined;
  const logo = toolLogo(info);
  logo.id = uniqueId('tool-logo');
  age.before(logo);
  const labelledBy = group.getAttribute('aria-labelledby');
  group.setAttribute('aria-labelledby', labelledBy === null ? logo.id : `${labelledBy} ${logo.id}`);
  return logo;
}

/** Writes the age of `since` into `element` and marks it for the ticking timer; hides it when unknown. */
export function setAge(element: HTMLElement, since: number | undefined, now: number, locale: string): void {
  if (since === undefined || !Number.isFinite(since)) {
    setAttr(element, 'data-since', undefined);
    showText(element, undefined);
    return;
  }
  setAttr(element, 'data-since', String(since));
  showText(element, formatAge(now - since, locale));
}

/** What the card's × does, in words. */
function dismissKey(record: SessionRecord): 'card.setAside' | 'card.stopWaiting' | 'card.dismiss' {
  if (record.state === 'unanswered') return 'card.setAside';
  return record.canStopWaiting === true ? 'card.stopWaiting' : 'card.dismiss';
}

export interface CardHandlers {
  open(id: string): void;
  /** Forget a closed session, or set a seen, unanswered question aside. */
  dismiss(id: string): void;
}

export class CardView {
  readonly element = el('div', 'card');
  private readonly label = el('span', 'chip-label');
  /** Says to assistive technology that this window has the session open; empty and hidden otherwise. */
  private readonly here = el('span', 'here');
  /** The tool's logo, made on the first update of a known tool and kept. */
  private logo?: SVGSVGElement;
  private readonly age = el('span', 'age');
  /** Shown on a closed card (removes it), on an unanswered question (moves the session to the idle ones) and on a wait that can be stopped. */
  private readonly dismiss = el('button', 'dismiss');
  private readonly title = el('div', 'title');
  private readonly progress = el('div', 'progress');
  private readonly progressCount = el('span', 'progress-count');
  private readonly progressBar = el('progress', 'progress-bar');
  private readonly progressCurrent = el('span', 'progress-current');
  private readonly body = el('div', 'body');
  /** Background commands counted by state, e.g. 'Background: 1 failed · 2 running'. No command is named here. */
  private readonly jobs = el('div', 'jobs');
  private jobsSignature = '';
  private readonly lead = el('div', 'lead');
  private readonly leadText = el('span', 'lead-text');
  /** How long the work named in the lead has run; only on a waiting card. */
  private readonly leadAge = el('span', 'lead-age');
  /**
   * Holds the message text: its last sentences that fit, anchored at the end by the stylesheet; with `head`, one
   * sentence longer than the window, from its start and cut at its end.
   */
  private readonly output = el('div', 'output tail');
  private readonly outputText = el('span', 'output-text');
  /** The message as the record has it, cut to `MAX_CARD_TEXT`; undefined while loading or without one. */
  private message: string | undefined;
  /** The width, layout and message the shown text was fitted to. */
  private fittedTo: string | undefined;
  /** Branch on the left, model · effort and tokens on the right; the peer name lives in the preview. */
  private readonly footer = el('div', 'footer');
  private readonly branch = el('span', 'branch');
  private readonly model = el('span', 'model');
  private readonly tokens = el('span', 'tokens');

  constructor(readonly id: string, handlers: CardHandlers) {
    const card = this.element;
    card.dataset.card = '';
    card.dataset.id = id;
    card.tabIndex = 0;
    // Dragged to reorder (`reorder.ts`); idle rows are not cards and never draggable.
    card.setAttribute('draggable', 'true');
    // A group, not a button: a button's content is presentational, which would hide the message
    // and the footer from assistive technology.
    card.setAttribute('role', 'group');
    this.label.id = uniqueId('card-state');
    this.title.id = uniqueId('card-title');
    this.here.id = uniqueId('card-here');
    card.setAttribute('aria-labelledby', `${this.label.id} ${this.title.id}`);

    const chip = el('div', 'chip');
    const marker = el('span', 'marker');
    marker.setAttribute('aria-hidden', 'true');
    chip.append(marker, this.label, this.here);

    this.progressBar.setAttribute('aria-hidden', 'true');
    this.progress.append(this.progressCount, this.progressBar, this.progressCurrent);
    this.output.append(this.outputText);
    refits.set(this.output, () => this.fitMessage());
    resized?.observe(this.output);
    this.lead.append(this.leadText, this.leadAge);
    this.jobs.hidden = true;
    this.body.append(this.jobs, this.lead, this.output);

    this.branch.dataset.field = 'branch';
    this.model.dataset.field = 'model';
    this.tokens.dataset.field = 'tokens';
    this.footer.append(this.branch, this.model, this.tokens);

    this.dismiss.type = 'button';
    this.dismiss.textContent = '×';
    this.dismiss.hidden = true;
    this.dismiss.addEventListener('click', () => {
      // The card is about to go: a keyboard user keeps their place on a neighbour.
      const neighbour = card.nextElementSibling ?? card.previousElementSibling;
      if (card.contains(document.activeElement) && neighbour instanceof HTMLElement) neighbour.focus();
      handlers.dismiss(this.id);
    });
    const corner = el('div', 'corner');
    corner.append(this.age, this.dismiss);

    card.append(chip, corner, this.title, this.progress, this.body, this.footer);
    onActivate(card, () => handlers.open(this.id));
  }

  update(record: ViewRecord, model: ViewModel): void {
    const { strings, locale, now } = model;
    const label = chipLabel(record, strings);
    const title = titleText(record, strings);
    const card = this.element;
    if (card.dataset.state !== record.state) card.dataset.state = record.state;

    showText(this.label, label);
    showHere(this.here, card, record, strings);
    this.logo ??= logoBefore(this.age, record.source, card);
    setAge(this.age, record.stateSince, now, locale);
    showText(this.title, title);
    this.title.classList.toggle('unknown', line(record.title) === undefined);
    const dismissable = record.state === 'closed' || record.state === 'unanswered' || record.canStopWaiting === true;
    // A control that goes away while it has the focus hands the focus to its card.
    if (!dismissable && document.activeElement === this.dismiss) card.focus();
    this.dismiss.hidden = !dismissable;
    const dismissLabel = strings[dismissKey(record)];
    setAttr(this.dismiss, 'aria-label', dismissLabel);
    setAttr(this.dismiss, 'title', dismissLabel);
    this.updateProgress(record);
    this.updateBody(record, model);
    this.updateFooter(record, model);
  }

  private updateProgress(record: SessionRecord): void {
    const p = record.progress;
    const known = p !== undefined && Number.isFinite(p.done) && Number.isFinite(p.total) && p.total > 0;
    this.progress.hidden = !known;
    if (!known) return;
    showText(this.progressCount, `${p.done}/${p.total}`);
    setAttr(this.progressBar, 'max', String(p.total));
    setAttr(this.progressBar, 'value', String(Math.min(Math.max(p.done, 0), p.total)));
    showText(this.progressCurrent, line(p.current));
  }

  private updateJobs(record: SessionRecord, strings: Strings): void {
    const jobs = jobsOf(record);
    const parts = JOB_ORDER
      .map((status) => ({ status, count: jobs.filter((job) => job.status === status).length }))
      .filter((part) => part.count > 0)
      .map(({ status, count }) => ({ status, text: `${count} ${strings[JOB_KEYS[status]]}` }));
    this.jobs.hidden = parts.length === 0;
    const signature = parts.length === 0 ? '' : JSON.stringify([strings['jobs.label'], parts]);
    if (signature === this.jobsSignature) return;
    this.jobsSignature = signature;
    const nodes: (Node | string)[] = [];
    if (parts.length > 0) {
      const label = el('span', 'jobs-label');
      label.textContent = `${strings['jobs.label']}:`;
      nodes.push(label);
    }
    parts.forEach((part, index) => {
      const count = el('span', 'job-count');
      count.dataset.status = part.status;
      count.textContent = part.text;
      nodes.push(index === 0 ? ' ' : ' · ', count);
    });
    this.jobs.replaceChildren(...nodes);
  }

  private updateBody(record: SessionRecord, { strings, now, locale }: ViewModel): void {
    this.updateJobs(record, strings);
    showText(this.leadText, leadText(record, strings));
    this.lead.hidden = this.leadText.hidden;
    setAge(this.leadAge, waitsOf(record)[0]?.since, now, locale);
    const loading = record.loading === true;
    this.output.classList.toggle('quiet', loading);
    const message = loading || record.lastOutput === undefined ? undefined : clampText(record.lastOutput, MAX_CARD_TEXT).trim() || undefined;
    this.message = message;
    if (message === undefined) {
      this.fittedTo = undefined;
      this.output.classList.remove('head');
      showText(this.outputText, loading ? strings['card.loading'] : undefined);
    } else {
      this.fitMessage();
    }
    this.output.hidden = this.outputText.hidden;
    this.body.hidden = this.jobs.hidden && this.lead.hidden && this.output.hidden;
    // The pointer resting on the body opens the preview (`preview.ts`), which shows more of the same text; a card
    // without a body opens it from its title. The rest of the card is only a click target.
    setAttr(this.body, 'data-preview-zone', this.body.hidden ? undefined : '');
    setAttr(this.title, 'data-preview-zone', this.body.hidden ? '' : undefined);
  }

  /**
   * Shows the last sentences of the message that fit the window, measured in the card as laid out (`fitText.ts`).
   * On one line (the rows layout) the last sentence, cut at its end by the line. A window with no size yet (not
   * in the page, or hidden) shows the message as it is, anchored at its end, until it has one. Called again once
   * the card is in the page, and when the window's size changes; a window already fitted to the same is left.
   */
  fitMessage(): void {
    const message = this.message;
    if (message === undefined) return;
    const style = this.output.isConnected ? getComputedStyle(this.output) : undefined;
    const inline = style?.display.startsWith('inline') === true;
    const width = this.output.clientWidth;
    const key = `${width} ${String(inline)} ${message}`;
    if (key === this.fittedTo && !this.outputText.hidden) return;
    this.output.classList.remove('head');
    this.outputText.hidden = false;
    this.output.hidden = false;
    const limit = Number.parseFloat(style?.maxHeight ?? '');
    let fitted: Fitted;
    if (inline) {
      fitted = { text: fitTail(message, () => false).text, overflows: false };
    } else if (style === undefined || width === 0 || !Number.isFinite(limit)) {
      fitted = { text: message, overflows: false };
    } else {
      fitted = fitTail(message, (shown) => {
        this.outputText.textContent = shown;
        return this.outputText.offsetHeight <= limit + 1;
      });
    }
    this.fittedTo = style !== undefined && (inline || width > 0) ? key : undefined;
    this.outputText.textContent = fitted.text;
    this.output.classList.toggle('head', fitted.overflows);
  }

  private updateFooter(record: SessionRecord, model: ViewModel): void {
    const { strings, locale } = model;
    const branch = line(record.branch);
    showText(this.branch, branch);
    // A long branch name is cut with an ellipsis on a narrow card: the tooltip has all of it.
    setAttr(this.branch, 'title', branch);
    const name = line(record.model);
    const modelEffort = [name === undefined ? undefined : cardModel(record.source, name), line(record.effort)]
      .filter((part) => part !== undefined).join(' · ');
    showText(this.model, modelEffort);
    setAttr(this.model, 'title', name);

    const figure = tokenFigure(record, locale);
    showText(this.tokens, figure?.text);
    const note = figure?.partial ? strings['tokens.partial'] : undefined;
    setAttr(this.tokens, 'title', note);
    setAttr(this.tokens, 'aria-label', note === undefined ? undefined : `${figure?.text}, ${note}`);

    this.footer.hidden = [this.branch, this.model, this.tokens].every((item) => item.hidden);
  }
}
