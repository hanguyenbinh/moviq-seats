import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import i18n, { setLanguage } from '../i18n';
import { formErrorText, passwordError, serverFieldErrors } from './form';

const t = i18n.t.bind(i18n);

/** Coverage review 2026-12-19: form helpers (R§12 bounds, contracts/api.md §Errors). */
describe('form helpers', () => {
  setLanguage('en');

  it('happy/validation: passwordError — empty, short, 8 bytes ok', () => {
    expect(passwordError(t, '')).toBe('This field is required.');
    expect(passwordError(t, '1234567')).toBe('Must be at least 8 characters.');
    expect(passwordError(t, '12345678')).toBeUndefined();
  });

  it('edge: serverFieldErrors keeps the first message per field; missing params → none', () => {
    const err = new ApiError(400, 'VALIDATION_FAILED', {}, [
      { field: 'title', rule: 'required' },
      { field: 'title', rule: 'maxLength', params: { max: 200 } },
      { field: 'capacity', rule: 'min', params: { min: 1 } },
    ]);
    expect(serverFieldErrors(t, err)).toEqual({ title: 'This field is required.', capacity: 'Must be at least 1.' });
  });

  it('edge: TOO_MANY_ATTEMPTS minutes from params, then Retry-After, then 60 s; never below 1', () => {
    expect(formErrorText(t, new ApiError(429, 'TOO_MANY_ATTEMPTS', { retryAfter: 125 }))).toBe('Too many attempts. Try again in 3 minutes.');
    expect(formErrorText(t, new ApiError(429, 'TOO_MANY_ATTEMPTS', {}, [], undefined, 30))).toBe('Too many attempts. Try again in 1 minute.');
    expect(formErrorText(t, new ApiError(429, 'TOO_MANY_ATTEMPTS'))).toBe('Too many attempts. Try again in 1 minute.');
  });
});
