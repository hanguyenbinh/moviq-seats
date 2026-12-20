import { DomainError } from '../../shared/domain/domain-error';
import { parsePositiveInt, parseSort } from '../../shared/web/list-params';
import { USER_SORT_FIELDS, UserFilters, UserListParams, UserRegistrationParams } from '../application/user-reads';

export type RawQuery = Record<string, unknown>;

const ROLES = ['USER', 'ADMIN'] as const;
const STATUSES = ['ACTIVE', 'DISABLED', 'DELETED'] as const;
const REGISTRATION_STATUSES = ['CONFIRMED', 'WAITLISTED', 'CANCELLED'] as const;
const PAGE_SIZES = [20, 50, 100] as const;
export const Q_MAX = 100;
/** ISO-8601 with an offset (R§13): a date picker sends the next day's midnight as `createdTo`. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export const fail = (field: string, rule: 'string' | 'maxLength' | 'oneOf' | 'dateTime' | 'uuid', params: Record<string, unknown> = {}): DomainError =>
  new DomainError('VALIDATION_FAILED', {}, [{ field, rule, params }]);

/** A single query value; an empty one counts as absent; a repeated one (array) is a type error. */
export function text(raw: RawQuery, field: string): string | undefined {
  const v = raw[field];
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string') throw fail(field, 'string');
  return v;
}

export function oneOf<T extends string>(raw: RawQuery, field: string, values: readonly T[]): T | undefined {
  const v = text(raw, field);
  if (v === undefined) return undefined;
  if (!(values as readonly string[]).includes(v)) throw fail(field, 'oneOf', { values });
  return v as T;
}

export function date(raw: RawQuery, field: string): Date | undefined {
  const v = text(raw, field);
  if (v === undefined) return undefined;
  const d = new Date(v);
  if (!ISO_WITH_OFFSET.test(v) || Number.isNaN(d.getTime())) throw fail(field, 'dateTime');
  return d;
}

/** `q, role, status, createdFrom, createdTo` — the filters of the list and of its CSV export. */
export function parseUserFilters(raw: RawQuery): UserFilters {
  const q = text(raw, 'q');
  if (q !== undefined && q.length > Q_MAX) throw fail('q', 'maxLength', { max: Q_MAX });
  const out: UserFilters = {};
  if (q !== undefined) out.q = q;
  const role = oneOf(raw, 'role', ROLES);
  if (role) out.role = role;
  const status = oneOf(raw, 'status', STATUSES);
  if (status) out.status = status;
  const from = date(raw, 'createdFrom');
  if (from) out.createdFrom = from;
  const to = date(raw, 'createdTo');
  if (to) out.createdTo = to;
  return out;
}

export function paging(raw: RawQuery): { page: number; pageSize: number } {
  const page = text(raw, 'page');
  const size = text(raw, 'pageSize');
  const pageSize = size === undefined ? 20 : Number(size);
  if (!(PAGE_SIZES as readonly number[]).includes(pageSize) || !/^\d+$/.test(size ?? '20')) throw fail('pageSize', 'oneOf', { values: PAGE_SIZES });
  return { page: page === undefined ? 1 : parsePositiveInt(page, 'page', 500), pageSize };
}

/** The users list: filters, `sort` (name | email | createdAt), `page` 1–500, `pageSize` 20 | 50 | 100 (R§12). */
export function parseUserList(raw: RawQuery): UserListParams {
  const filters = parseUserFilters(raw);
  const sort = parseSort(text(raw, 'sort'), USER_SORT_FIELDS, { field: 'createdAt', dir: 'desc' });
  return { ...filters, sort, ...paging(raw) };
}

/** `GET /admin/users/:id/registrations?status&page&pageSize`. */
export function parseRegistrationParams(raw: RawQuery): UserRegistrationParams {
  const status = oneOf(raw, 'status', REGISTRATION_STATUSES);
  return { ...(status ? { status } : {}), ...paging(raw) };
}
