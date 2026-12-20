import type { TFunction } from 'i18next';
import type { InputHTMLAttributes } from 'react';
import { ApiError } from '../api/client';

export type FieldErrors = Record<string, string>;

/** A labelled input with its error under it (`aria-describedby`, WCAG basics of R§14). */
export function Field({ name, label, error, ...input }: { name: string; label: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const errorId = `${name}-error`;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} {...input} />
      {error ? (
        <p id={errorId} className="field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** R§12 password bounds: 8–72 bytes UTF-8. */
export function passwordError(t: TFunction, value: string): string | undefined {
  if (!value) return t('validation.required');
  const bytes = utf8Bytes(value);
  if (bytes < 8) return t('validation.minLength', { min: 8 });
  if (bytes > 72) return t('validation.passwordBytes', { max: 72 });
  return undefined;
}

/** Server `fields[]` → messages per field (contracts/api.md §Errors). */
export function serverFieldErrors(t: TFunction, err: ApiError): FieldErrors {
  const out: FieldErrors = {};
  for (const f of err.fields) out[f.field] ??= t(`validation.${f.rule}`, f.params ?? {});
  return out;
}

/**
 * The one text of an ApiError for every non-admin screen (and, through `describeError`, the admin): TOO_MANY_ATTEMPTS in
 * whole minutes (rounded up); RATE_LIMITED in seconds from `params`, else the `Retry-After` header, else 1 (nginx 429
 * bodies carry only `code`); others by code.
 */
export function formErrorText(t: TFunction, err: ApiError): string {
  if (err.code === 'TOO_MANY_ATTEMPTS') {
    const seconds = Number(err.params.retryAfter ?? err.retryAfter ?? 60);
    return t('errors.TOO_MANY_ATTEMPTS', { minutes: Math.max(1, Math.ceil(seconds / 60)) });
  }
  if (err.code === 'RATE_LIMITED') return t('errors.RATE_LIMITED', { ...err.params, retryAfter: err.params.retryAfter ?? err.retryAfter ?? 1 });
  return t(`errors.${err.code}`, err.params);
}

export const dropEmpty = (e: Record<string, string | undefined>): FieldErrors =>
  Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as FieldErrors;
