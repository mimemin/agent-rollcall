import { describe, expect, it } from 'vitest';
import { clampText, formatAge, formatTokens } from '../../src/model/format';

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
