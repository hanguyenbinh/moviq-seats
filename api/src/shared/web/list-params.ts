import { DomainError } from '../domain/domain-error';

const bad = (field: 'cursor' | 'sort'): DomainError =>
  new DomainError('VALIDATION_FAILED', {}, [{ field, rule: field, params: {} }]);

/** Opaque cursor = base64url JSON of the sort key; bad → DomainError VALIDATION_FAILED field `cursor` (R§12; T028). */
export function parseCursor<T>(raw: string | undefined): T | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw bad('cursor');
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (value === null || typeof value !== 'object') throw bad('cursor');
    return value as T;
  } catch {
    throw bad('cursor');
  }
}

export function encodeCursor(key: unknown): string {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

/** `sort=<field>:<asc|desc>` from an allow-list; bad → VALIDATION_FAILED field `sort` (R§12; T028). */
export function parseSort<F extends string>(
  raw: string | undefined,
  allowed: readonly F[],
  fallback: { field: F; dir: 'asc' | 'desc' },
): { field: F; dir: 'asc' | 'desc' } {
  if (raw === undefined || raw === '') return fallback;
  const m = /^([A-Za-z]+):(asc|desc)$/.exec(raw);
  if (!m || !(allowed as readonly string[]).includes(m[1])) throw bad('sort');
  return { field: m[1] as F, dir: m[2] as 'asc' | 'desc' };
}

/** `?limit=` of public lists: 1–100, default 50 (contracts/api.md §Lists). */
export function parseLimit(raw: string | undefined): number {
  return raw === undefined || raw === '' ? 50 : parsePositiveInt(raw, 'limit', 100);
}

/** A whole number ≥ 1 (and ≤ max) from a query string; bad → VALIDATION_FAILED on that field. */
export function parsePositiveInt(raw: string, field: string, max?: number): number {
  const fail = (rule: 'integer' | 'min' | 'max', params: Record<string, unknown>) =>
    new DomainError('VALIDATION_FAILED', {}, [{ field, rule, params }]);
  if (!/^\d+$/.test(raw)) throw fail('integer', {});
  const n = Number(raw);
  if (n < 1) throw fail('min', { min: 1 });
  if (max !== undefined && n > max) throw fail('max', { max });
  if (!Number.isSafeInteger(n)) throw fail('integer', {});
  return n;
}

/** A cursor whose decoded key must pass `valid`; anything else → VALIDATION_FAILED field `cursor`. */
export function parseCursorOf<T>(raw: string | undefined, valid: (key: Record<string, unknown>) => boolean): T | undefined {
  const key = parseCursor<Record<string, unknown>>(raw);
  if (key === undefined) return undefined;
  if (!valid(key)) throw bad('cursor');
  return key as T;
}

const UUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_TIME = Date.UTC(1970, 0, 1);
const MAX_TIME = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** A uuid inside a cursor key: the real 8-4-4-4-12 hex form, so the database cast cannot fail (contracts/api.md:29). */
export function isCursorUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_KEY.test(v);
}

/** A timestamp inside a cursor key: ISO text that round-trips through `Date`, year 1970–9999 (the database cast cannot fail). */
export function isCursorTimestamp(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const t = new Date(v).getTime();
  return Number.isFinite(t) && t >= MIN_TIME && t <= MAX_TIME && new Date(t).toISOString() === v;
}
