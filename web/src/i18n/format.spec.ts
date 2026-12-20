import { describe, expect, it } from 'vitest';
import { formatNumber } from './format';

/** Coverage review 2026-12-19: numbers per language (R§15). */
describe('formatNumber', () => {
  it('happy: grouping follows the language', () => {
    expect(formatNumber(100000, 'en')).toBe('100,000');
    expect(formatNumber(100000, 'vi')).toBe('100.000');
  });
});
