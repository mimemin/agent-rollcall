// Turns what the host knows into the model the webview draws. Pure; no VS Code access.
import { needsYou, sortRecords } from '../model/order';
import type { SessionRecord } from '../model/sessionRecord';
import { isViewMode, type ViewMode, type ViewModel, type ViewRecord } from '../webview/protocol';
import { checkCanOpen } from './openSession';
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
  /** This window's workspace folders, as file system paths. */
  workspaceFolders: string[];
  /** Whether the official Claude Code extension is installed in this window. */
  officialInstalled: boolean;
  platform: NodeJS.Platform;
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

/** The records sorted by the remembered order, each saying whether this window can open it and, if not, why. */
export function buildViewModel(inputs: ViewModelInputs): ViewModel {
  const strings = getStrings(inputs.locale);
  const records: ViewRecord[] = sortRecords(inputs.records, inputs.order).map((r) => {
    const check = checkCanOpen(r, inputs.workspaceFolders, inputs.officialInstalled, inputs.platform);
    return check.canOpen
      ? { ...r, canOpen: true }
      : { ...r, canOpen: false, cannotOpenReason: strings[`open.${check.reason}`] };
  });
  return {
    records,
    viewMode: readViewMode(inputs.viewMode),
    now: inputs.now,
    locale: inputs.locale,
    strings,
    previewDelayMs: readPreviewDelay(inputs.previewDelayMs),
    homeFound: inputs.homeFound,
    loaded: inputs.loaded,
  };
}
