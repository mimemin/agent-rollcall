// Text and number formatting shared by the reader and the panel. Pure; no VS Code API.

/**
 * C0 control characters except tab (U+0009) and line feed (U+000A), DEL, the C1 range, and the
 * bidirectional controls (embeddings, overrides, isolates, LRM/RLM, the Arabic letter mark): a
 * right-to-left override in a title would visually reorder the text after it. Zero-width joiners
 * (U+200D, inside emoji) are kept.
 */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/** Strips the control characters listed at CONTROL; keeps \n and \t. */
export function stripControl(text: string): string {
  return text.replace(CONTROL, '');
}

/**
 * At most the last `max` characters of `text`, prefixed with '…' when cut, without the control
 * characters of `stripControl` (\n and \t stay). A cut never leaves half a surrogate pair at the start.
 */
export function clampText(text: string, max: number): string {
  const clean = stripControl(text);
  if (clean.length <= max) return clean;
  let start = clean.length - max;
  if (isLowSurrogate(clean.charCodeAt(start))) start++;
  return '…' + clean.slice(start);
}

/** At most the first `max` characters of `text`, ending in '…' when cut, never on half a surrogate pair. */
export function clampStart(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end--;
  return text.slice(0, end) + '…';
}

const isTurkish = (locale: string): boolean => locale.split(/[-_]/)[0]?.toLowerCase() === 'tr';

/**
 * The model id as the card shows it: without the vendor prefix and a trailing release date
 * ('claude-sonnet-4-6-20260101' → 'sonnet-4-6'). Other ids pass through; the preview shows the full id.
 */
export function shortModel(model: string): string {
  const short = model.replace(/^claude-/, '').replace(/-\d{8}$/, '');
  return short === '' ? model : short;
}

const TOKEN_UNITS = [{ size: 1_000, suffix: 'K' }, { size: 1_000_000, suffix: 'M' }] as const;

/** 950 → '950', 640_000 → '640K', 2_400_000 → '2.4M' ('2,4M' for tr). One decimal below 10 of a unit. */
export function formatTokens(n: number, locale: string): string {
  const whole = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  const number = (v: number, digits: number): string =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits, useGrouping: false }).format(v);
  if (whole < 1_000) return number(whole, 0);

  const scaledIn = (index: number): { value: number; digits: number } => {
    const scaled = whole / TOKEN_UNITS[index].size;
    const digits = scaled < 10 ? 1 : 0;
    return { value: Math.round(scaled * 10 ** digits) / 10 ** digits, digits };
  };
  let index = whole >= 1_000_000 ? 1 : 0;
  let shown = scaledIn(index);
  // 999_900 rounds to 1000K: show it as 1M instead.
  if (shown.value >= 1_000 && index < TOKEN_UNITS.length - 1) shown = scaledIn(++index);
  return number(shown.value, shown.digits) + TOKEN_UNITS[index].suffix;
}

/** '12s' '3m' '2h' '4d' (tr: '12 sn' '3 dk' '2 sa' '4 g'), rounded down. */
export function formatAge(ms: number, locale: string): string {
  const seconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const [s, m, h, d] = isTurkish(locale) ? [' sn', ' dk', ' sa', ' g'] : ['s', 'm', 'h', 'd'];
  if (seconds < 60) return `${seconds}${s}`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}${m}`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}${h}`;
  return `${Math.floor(seconds / 86_400)}${d}`;
}
