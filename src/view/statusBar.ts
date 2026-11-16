// The status bar item's text and hover (spec §5.10). Pure; no VS Code import: the extension passes
// in the hover's MarkdownString as the `md` interface and copies the model onto the StatusBarItem.
//
// Titles, peer names and excerpts come from session transcripts and are untrusted. They reach the
// hover only through `appendText`, which escapes markdown; the only markdown written here is the
// list markers, line breaks and the one fixed link that opens the panel.
import { isActive, needsYou, sortRecords } from '../model/order';
import { clampStart, clampText, stripControl } from '../model/format';
import type { SessionRecord } from '../model/sessionRecord';
import { fill, type Strings } from './strings';

/** The id of the glyph the manifest contributes (`contributes.icons`): the roll-call list of the extension icon. */
export const STATUS_ICON_ID = 'agent-rollcall-logo';
const STATUS_ICON = `$(${STATUS_ICON_ID})`;

/** The command the hover's link runs; the hover's MarkdownString trusts this command and no other. */
export const OPEN_PANEL_COMMAND = 'agentRollcall.focus';

const MAX_LINES = 10;
const TITLE_MAX = 60;
const EXCERPT_MAX = 80;
const SEPARATOR = ' · ';
const LIST_ITEM = '- ';
const LINE_END = '\n';
const PARAGRAPH_BREAK = '\n\n';

export interface StatusLine { state: string; title: string; excerpt: string }

export interface StatusModel {
  /** The glyph, then the view title, followed by a colon and the count when it is above 0 ("Sessions: 2"). */
  text: string;
  /** Active sessions: every running session that is not idle. A closed session is not one. */
  count: number;
  /** How many of them need the user. */
  needing: number;
  /** At most ten of the active sessions: waiting for you first, then your turn, then unanswered questions, then the rest, each group in card order. */
  lines: StatusLine[];
  /** Whether at least one session is waiting for the user (not only a turn to take). */
  anyWaiting: boolean;
  /** Both counts as full sentences, for screen readers. */
  aria: string;
}

/** `text` without control characters, its line breaks, tabs and runs of spaces collapsed to one space. */
const oneLine = (text: string): string => stripControl(text).replace(/\s+/g, ' ').trim();

/** The record's title, or its peer name when it has none; empty when neither is known. */
function titleOf(record: SessionRecord): string {
  const title = oneLine(record.title ?? '');
  return clampStart(title !== '' ? title : oneLine(record.peerName ?? ''), TITLE_MAX);
}

/**
 * What a waiting session waits for, else the end of the last output; empty while loading or unknown.
 * A working session has none: what it is doing and what it said last change with every tool call, and
 * VS Code redraws an open hover at every change of its content (measured on four sessions: every
 * change of the hover within a minute was such an excerpt). The panel shows that line.
 */
function excerptOf(record: SessionRecord): string {
  if (record.loading === true || record.state === 'working') return '';
  if (record.state === 'waitingForYou') return clampStart(oneLine(record.stateDetail ?? ''), EXCERPT_MAX);
  return clampText(oneLine(record.lastOutput ?? ''), EXCERPT_MAX);
}

/**
 * Both counts as sentences: "3 active sessions. 1 session needs you". Until the sessions are
 * `settled` (read once, none still loading) a zero is a guess: then no active session reads as just
 * the view title, and "no session needs you" is left out.
 */
function ariaOf(active: number, needing: number, strings: Strings, settled: boolean): string {
  if (active === 0) return settled ? strings['status.active.none'] : strings['view.title'];
  const activePart = active === 1 ? strings['status.active.one'] : fill(strings['status.active.some'], active);
  if (needing === 0) return settled ? `${activePart}. ${strings['status.aria.none']}` : activePart;
  return `${activePart}. ${needing === 1 ? strings['status.aria.one'] : fill(strings['status.aria.some'], needing)}`;
}

/**
 * The status model for `records`. The count is the active sessions (running and not idle); the lines
 * list them, those waiting for the user first, then those whose turn it is, then the questions seen
 * and left unanswered, then the rest, each group in the order of the cards (`order` is the remembered card order). `loaded` is whether the
 * sessions have been read once (the view's `loaded`); until then, and while any record is still
 * `loading` (its transcript not yet read to its end), a zero is a guess.
 */
export function buildStatus(records: SessionRecord[], strings: Strings, order: string[] = [], loaded = true): StatusModel {
  const active = sortRecords(records, order).filter((r) => isActive(r.state));
  const waiting = active.filter((r) => r.state === 'waitingForYou');
  const turn = active.filter((r) => r.state === 'yourTurn');
  const unanswered = active.filter((r) => r.state === 'unanswered');
  const grouped = [...waiting, ...turn, ...unanswered, ...active.filter((r) => !needsYou(r.state))];
  const count = active.length;
  const needing = waiting.length + turn.length + unanswered.length;
  return {
    text: `${STATUS_ICON} ${count > 0 ? `${strings['view.title']}: ${count}` : strings['view.title']}`,
    count,
    needing,
    lines: grouped.slice(0, MAX_LINES).map((r) => ({
      state: strings[`state.${r.state}`],
      title: titleOf(r),
      excerpt: excerptOf(r),
    })),
    anyWaiting: waiting.length > 0,
    // A closed session is never counted, so its loading settles nothing.
    aria: ariaOf(count, needing, strings, loaded && !records.some((r) => r.loading === true && r.state !== 'closed')),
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
 * Writes the hover: a list with one plain-text item per listed session (state · title · excerpt,
 * unknown parts left out), "and N more" when not every session is listed, then the link that opens
 * the panel. A list, since a long item wraps and plain lines then read as one paragraph. Every item
 * starts with the state, a word of our own, so no transcript text stands right after a marker.
 */
export function toTooltip(
  model: StatusModel,
  strings: Strings,
  md: { appendText(t: string): void; appendMarkdown(t: string): void },
): void {
  for (const line of model.lines) {
    md.appendMarkdown(LIST_ITEM);
    md.appendText(defuseAutolinks([line.state, line.title, line.excerpt].filter((s) => s !== '').join(SEPARATOR)));
    md.appendMarkdown(LINE_END);
  }
  // A blank line ends the list.
  if (model.lines.length > 0) md.appendMarkdown(LINE_END);
  const more = model.count - model.lines.length;
  if (more > 0) {
    md.appendText(fill(strings['status.more'], more));
    md.appendMarkdown(PARAGRAPH_BREAK);
  }
  md.appendMarkdown(`[${escapeLinkText(strings['status.openPanel'])}](command:${OPEN_PANEL_COMMAND})`);
}
