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

/** The id of the glyph the manifest contributes (`contributes.icons`): the roll-call list of the extension icon. */
export const STATUS_ICON_ID = 'agent-rollcall-logo';
const STATUS_ICON = `$(${STATUS_ICON_ID})`;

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
  /** The glyph, then the view title, followed by a colon and the count when it is above 0 ("Sessions: 2"). */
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
const oneLine = (text: string): string => stripControl(text).replace(/\s+/g, ' ').trim();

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

/** The count as a sentence. Before the first read a zero is not known yet: then just the view title. */
function ariaOf(count: number, strings: Strings, loaded: boolean): string {
  if (count === 0) return loaded ? strings['status.aria.none'] : strings['view.title'];
  return count === 1 ? strings['status.aria.one'] : fill(strings['status.aria.some'], count);
}

/**
 * The status model for `records`: the sessions that need the user, those waiting for the user first,
 * each group in the order of the cards (`order` is the remembered card order). `loaded` is whether the
 * sessions have been read once (the view's `loaded`); until then, and while any record is still
 * `loading` (its transcript not yet read to its end), "no session needs you" is a guess.
 */
export function buildStatus(records: SessionRecord[], strings: Strings, order: string[] = [], loaded = true): StatusModel {
  const count = needsYouCount(records);
  const needing = sortRecords(records, order).filter((r) => needsYou(r.state));
  const waiting = needing.filter((r) => r.state === 'waitingForYou');
  const grouped = [...waiting, ...needing.filter((r) => r.state !== 'waitingForYou')];
  return {
    text: `${STATUS_ICON} ${count > 0 ? `${strings['view.title']}: ${count}` : strings['view.title']}`,
    count,
    lines: grouped.slice(0, MAX_LINES).map((r) => ({
      state: strings[`state.${r.state}`],
      title: titleOf(r),
      excerpt: excerptOf(r),
    })),
    anyWaiting: waiting.length > 0,
    aria: ariaOf(count, strings, loaded && !records.some((r) => r.loading === true)),
  };
}

/** U+2060 WORD JOINER: invisible and unbreakable, so the text looks the same. */
const JOINER = '\u2060';

/**
 * Breaks every shape a markdown renderer turns into a link on its own, by inserting an invisible
 * word joiner, so a web, file or mail address in a transcript stays plain text:
 * - angle-bracket autolinks (`<https:x>`, `<file:/x>`, `<a@b.example>`): a joiner after every `<`,
 *   since the scheme or address must start right after it;
 * - bare GFM autolinks: `://`, `www.` and `@`.
 * Every other `:` is left alone, so paths like `C:\work\webshop` stay as they are.
 *
 * This rests on how VS Code's `MarkdownString.appendText` escapes (markdown punctuation and `>`, but
 * not `<`, `:`, `.` or `@`) and how its markdown renderer links text today; re-check it in a real
 * window when VS Code changes either.
 */
export const defuseAutolinks = (text: string): string =>
  text
    .replace(/</g, `<${JOINER}`)
    .replace(/:\/\//g, `:${JOINER}//`)
    .replace(/(www)\./gi, `$1${JOINER}.`)
    .replace(/@/g, `@${JOINER}`);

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
