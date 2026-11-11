// Turns what the host knows into the model the webview draws. Pure; no VS Code access.
import { needsYou, sortRecords } from '../model/order';
import type { SessionRecord } from '../model/sessionRecord';
import { isViewMode, type ViewMode, type ViewModel, type ViewRecord } from '../webview/protocol';
import { getStrings } from './strings';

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
  /** Whether the source has finished its first read (or there is no Claude home to read). */
  loaded: boolean;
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

/** The records sorted by the remembered order; no record can be opened yet (the jump comes later). */
export function buildViewModel(inputs: ViewModelInputs): ViewModel {
  const records: ViewRecord[] = sortRecords(inputs.records, inputs.order).map((r) => ({ ...r, canOpen: false }));
  return {
    records,
    viewMode: readViewMode(inputs.viewMode),
    now: inputs.now,
    locale: inputs.locale,
    strings: getStrings(inputs.locale),
    previewDelayMs: readPreviewDelay(inputs.previewDelayMs),
    homeFound: inputs.homeFound,
    loaded: inputs.loaded,
  };
}
