// The open windows as tabs in the status bar: what each item shows. Pure; no VS Code API.
import type { WindowEntry } from '../state/windowRegistry';
import { fill, type Strings } from './strings';

/** How many tabs have a key of their own. */
export const KEYED_TABS = 9;

export interface WindowTab {
  /** The window's key in the registry. */
  key: string;
  /** What reaches the window when it is opened. */
  target: string;
  /** This window's own tab. */
  current: boolean;
  /** Status bar text, with its `$(icon)`. */
  text: string;
  /** Plain text, one fact per line. */
  tooltip: string;
}

/** A window's name on one line, unable to draw a status bar icon. */
const plainName = (name: string): string => name.replace(/\s+/g, ' ').trim().replace(/\$\(/g, '$ (');

/**
 * One tab per window, in the order given (the order the windows registered); none with fewer than two
 * windows, since one window has nowhere to go. `needsYou` counts, per window key, the sessions waiting for
 * the user: shown on another window's tab only, this window's own count is the status item's.
 */
export function buildWindowTabs(
  windows: readonly WindowEntry[], selfKey: string | undefined, needsYou: ReadonlyMap<string, number>, strings: Strings,
): WindowTab[] {
  if (windows.length < 2) return [];
  return windows.map((window, index) => {
    const current = window.key === selfKey;
    const waiting = current ? 0 : needsYou.get(window.key) ?? 0;
    const lines = [window.target];
    if (waiting > 0) lines.push(fill(strings['tabs.waiting'], waiting));
    lines.push(strings[current ? 'tabs.current' : 'tabs.other']);
    if (index < KEYED_TABS) lines.push(`Alt+${index + 1}`);
    return {
      key: window.key,
      target: window.target,
      current,
      text: `$(${current ? 'circle-filled' : 'circle-outline'}) ${plainName(window.name)}${waiting > 0 ? ` ${waiting}` : ''}`,
      tooltip: lines.join('\n'),
    };
  });
}

/** The tab `delta` away from `current`, wrapping; from no tab, the first or the last; -1 with no tabs. */
export function nextIndex(count: number, current: number, delta: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}
