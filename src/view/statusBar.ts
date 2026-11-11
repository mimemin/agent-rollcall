// The status bar item's text and hover (spec §5.10). Pure; no VS Code import: the extension passes
// in the hover's MarkdownString as the `md` interface and copies the model onto the StatusBarItem.
//
// Titles, peer names and excerpts come from session transcripts and are untrusted. They reach the
// hover only through `appendText`, which escapes markdown; the only markdown written here is line
// breaks and the one fixed link that opens the panel.
import { needsYou, sortRecords } from '../model/order';
import { clampStart, clampText, stripControl } from '../model/format';
import type { SessionRecord } from '../model/sessionRecord';
import { fill, type Strings } from './strings';
import { needsYouCount } from './viewModel';

/** The command the hover's link runs; the hover's MarkdownString trusts this command and no other. */
export const OPEN_PANEL_COMMAND = 'agentRollcall.focus';

const MAX_LINES = 10;
const TITLE_MAX = 60;
const EXCERPT_MAX = 80;
const SEPARATOR = ' · ';
const LINE_BREAK = '  \n';
const PARAGRAPH_BREAK = '\n\n';

export interface StatusLine { state: string; title: string; excerpt: string }

export interface StatusModel {
  /** The view title, followed by the count when it is above 0. */
  text: string;
  /** Sessions that need the user. */
  count: number;
  /** At most ten of them: waiting for you first, then your turn, each group in card order. */
  lines: StatusLine[];
  /** Whether at least one of them is waiting for the user (not only a turn to take). */
  anyWaiting: boolean;
  /** The count as a full sentence, for screen readers. */
  aria: string;
}

/** `text` without control characters, its line breaks, tabs and runs of spaces collapsed to one space. */
const oneLine = (text: string): string => stripControl(text).replace(/[\s\u0085]+/g, ' ').trim();

/** The record's title, or its peer name when it has none; empty when neither is known. */
function titleOf(record: SessionRecord): string {
  const title = oneLine(record.title ?? '');
  return clampStart(title !== '' ? title : oneLine(record.peerName ?? ''), TITLE_MAX);
}

/** What a waiting session waits for, else the end of the last output; empty while loading or unknown. */
function excerptOf(record: SessionRecord): string {
  if (record.loading === true) return '';
  if (record.state === 'waitingForYou') return clampStart(oneLine(record.stateDetail ?? ''), EXCERPT_MAX);
  return clampText(oneLine(record.lastOutput ?? ''), EXCERPT_MAX);
}

function ariaOf(count: number, strings: Strings): string {
  if (count === 0) return strings['status.aria.none'];
  return count === 1 ? strings['status.aria.one'] : fill(strings['status.aria.some'], count);
}

/**
 * The status model for `records`: the sessions that need the user, those waiting for the user first,
 * each group in the order of the cards (`order` is the remembered card order).
 */
export function buildStatus(records: SessionRecord[], strings: Strings, order: string[] = []): StatusModel {
  const count = needsYouCount(records);
  const needing = sortRecords(records, order).filter((r) => needsYou(r.state));
  const waiting = needing.filter((r) => r.state === 'waitingForYou');
  const grouped = [...waiting, ...needing.filter((r) => r.state !== 'waitingForYou')];
  return {
    text: count > 0 ? `${strings['view.title']} ${count}` : strings['view.title'],
    count,
    lines: grouped.slice(0, MAX_LINES).map((r) => ({
      state: strings[`state.${r.state}`],
      title: titleOf(r),
      excerpt: excerptOf(r),
    })),
    anyWaiting: waiting.length > 0,
    aria: ariaOf(count, strings),
  };
}

/**
 * Breaks the shapes a markdown renderer turns into a link on its own (`https://`, `www.`, `a@b`) with
 * an invisible word joiner, so a web or mail address in a transcript stays plain text.
 */
const defuseAutolinks = (text: string): string =>
  text.replace(/:\/\//g, ':⁠//').replace(/(www)\./gi, '$1⁠.').replace(/@/g, '@⁠');

const escapeLinkText = (text: string): string => text.replace(/[\\[\]]/g, '\\$&');

/**
 * Writes the hover: one plain-text line per listed session (state · title · excerpt, unknown parts
 * left out), "and N more" when not every session is listed, then the link that opens the panel.
 */
export function toTooltip(
  model: StatusModel,
  strings: Strings,
  md: { appendText(t: string): void; appendMarkdown(t: string): void },
): void {
  const textLines = model.lines.map((line) => [line.state, line.title, line.excerpt].filter((s) => s !== '').join(SEPARATOR));
  const more = model.count - model.lines.length;
  if (more > 0) textLines.push(fill(strings['status.more'], more));
  textLines.forEach((line, index) => {
    md.appendText(defuseAutolinks(line));
    md.appendMarkdown(index < textLines.length - 1 ? LINE_BREAK : PARAGRAPH_BREAK);
  });
  md.appendMarkdown(`[${escapeLinkText(strings['status.openPanel'])}](command:${OPEN_PANEL_COMMAND})`);
}
