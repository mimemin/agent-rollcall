import { describe, expect, it } from 'vitest';
import { clampText, formatAge, formatTokens, shortModel, stripControl } from '../../src/model/format';

describe('stripControl', () => {
  it('removes C0 controls but keeps line feeds and tabs', () => {
    expect(stripControl('a\u0000b\u0007c\nd\te\r\u001b')).toBe('abc\nd\te');
  });

  it('removes DEL and the C1 range', () => {
    expect(stripControl('a\u007fb\u0080c\u0085d\u009be\u009f')).toBe('abcde');
  });

  it('removes the bidirectional controls, so a title cannot reorder what follows it', () => {
    const bidi = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F\u061C';

    expect(stripControl(`webshop${bidi} fix\u202Eevil`)).toBe('webshop fixevil');
  });

  it('keeps zero-width joiners inside emoji and ordinary non-ASCII text', () => {
    const family = '👩\u200D👩\u200D👧';

    expect(stripControl(`${family} Çalışıyor — ü ß 日本`)).toBe(`${family} Çalışıyor — ü ß 日本`);
  });
});

describe('clampText', () => {
  it('returns a short text unchanged', () => {
    expect(clampText('Running the tests now.', 100)).toBe('Running the tests now.');
  });

  it('keeps the end of a long text and marks the cut', () => {
    expect(clampText('abcdef', 3)).toBe('…def');
  });

  it('strips control characters except line feed and tab', () => {
    expect(clampText('a\u0000b\u0007c\nd\te\r\u001b', 100)).toBe('abc\nd\te');
  });

  it('never starts on the second half of a surrogate pair', () => {
    expect(clampText('x😀yz', 3)).toBe('…yz');
  });
});

describe('shortModel', () => {
  it('drops the vendor prefix and a release date', () => {
    expect(shortModel('claude-sonnet-4-6')).toBe('sonnet-4-6');
    expect(shortModel('claude-opus-4-5-20251101')).toBe('opus-4-5');
    expect(shortModel('claude-opus-4-7[1m]')).toBe('opus-4-7[1m]');
  });

  it('leaves other ids alone and never returns an empty name', () => {
    expect(shortModel('gpt-x')).toBe('gpt-x');
    expect(shortModel('claude-')).toBe('claude-');
    expect(shortModel('model-20251101x')).toBe('model-20251101x');
  });
});

describe('formatTokens', () => {
  it('shortens counts for en', () => {
    expect(formatTokens(950, 'en')).toBe('950');
    expect(formatTokens(640_000, 'en')).toBe('640K');
    expect(formatTokens(2_400_000, 'en')).toBe('2.4M');
  });

  it('shortens counts for tr', () => {
    expect(formatTokens(950, 'tr')).toBe('950');
    expect(formatTokens(640_000, 'tr')).toBe('640K');
    expect(formatTokens(2_400_000, 'tr')).toBe('2,4M');
  });

  it('moves to the next unit when rounding reaches a thousand', () => {
    expect(formatTokens(999_900, 'en')).toBe('1M');
  });
});

describe('formatAge', () => {
  it('names seconds, minutes, hours and days for en', () => {
    expect(formatAge(12_000, 'en')).toBe('12s');
    expect(formatAge(3 * 60_000, 'en')).toBe('3m');
    expect(formatAge(2 * 3_600_000, 'en')).toBe('2h');
    expect(formatAge(4 * 86_400_000, 'en')).toBe('4d');
  });

  it('names seconds, minutes, hours and days for tr', () => {
    expect(formatAge(12_000, 'tr')).toBe('12 sn');
    expect(formatAge(3 * 60_000, 'tr')).toBe('3 dk');
    expect(formatAge(2 * 3_600_000, 'tr-TR')).toBe('2 sa');
    expect(formatAge(4 * 86_400_000, 'tr')).toBe('4 g');
  });
});
