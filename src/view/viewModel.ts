// Turns what the host knows into the model the webview draws. Pure; no VS Code access.
import { needsYou, sortRecords } from '../model/order';
import type { SessionRecord } from '../model/sessionRecord';
import type { OpenCheck } from '../tools/tool';
import { isViewMode, type ViewMode, type ViewModel, type ViewRecord } from '../webview/protocol';
import { fill, getStrings } from './strings';

export const DEFAULT_PREVIEW_DELAY_MS = 350;

export interface ViewModelInputs {
  records: SessionRecord[];
  /** The remembered card order. */
  order: string[];
  /** The raw `agentRollcall.viewMode` setting. */
  viewMode: unknown;
  /** The raw `agentRollcall.previewDelayMs` setting. */
  previewDelayMs: unknown;
  locale: string;
  now: number;
  homeFound: boolean;
  /** The names of the enabled tools, in their order. */
  lookedFor: string[];
  /** Whether the sessions have been read once (or there is no data folder to read). */
  loaded: boolean;
  /** The tools whose files held a shape this build does not know, with the newest version seen. */
  formatIssues: { name: string; version?: string }[];
  /** The sessions of other windows, when there are any. */
  others?: ViewModel['others'];
  /** Whether this window can open the record, and if not why, in the user's language. */
  check(record: SessionRecord): OpenCheck;
  /** Whether this window has the record's session open now, as far as that is known. */
  here(record: SessionRecord): boolean;
}

/** The setting when it is one of the three modes, else 'auto'. */
export function readViewMode(value: unknown): ViewMode {
  return isViewMode(value) ? value : 'auto';
}

/** The setting when it is a finite number of at least 0, else the default. */
export function readPreviewDelay(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_PREVIEW_DELAY_MS;
}

/** Sessions waiting for the user or whose turn it is. */
export function needsYouCount(records: { state: SessionRecord['state'] }[]): number {
  return records.filter((r) => needsYou(r.state)).length;
}

/** The records sorted by the remembered order, each saying whether this window can open it (if not, why) and whether it has it open. */
export function buildViewModel(inputs: ViewModelInputs): ViewModel {
  const strings = getStrings(inputs.locale);
  const records: ViewRecord[] = sortRecords(inputs.records, inputs.order).map((r) => {
    const check = inputs.check(r);
    const here = inputs.here(r) ? { here: true as const } : {};
    if (!check.canOpen) return { ...r, canOpen: false, cannotOpenReason: check.reason, ...here };
    return check.label === undefined ? { ...r, canOpen: true, ...here } : { ...r, canOpen: true, openLabel: check.label, ...here };
  });
  return {
    records,
    viewMode: readViewMode(inputs.viewMode),
    now: inputs.now,
    locale: inputs.locale,
    strings,
    previewDelayMs: readPreviewDelay(inputs.previewDelayMs),
    homeFound: inputs.homeFound,
    lookedFor: [...inputs.lookedFor],
    loaded: inputs.loaded,
    notices: inputs.formatIssues.map((issue) =>
      fill(strings['notice.format'], issue.version === undefined ? issue.name : `${issue.name} ${issue.version}`)),
    ...(inputs.others === undefined ? {} : { others: inputs.others }),
  };
}
