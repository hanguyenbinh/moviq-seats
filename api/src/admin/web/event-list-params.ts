import { parseSort } from '../../shared/web/list-params';
import {
  EVENT_SORT_FIELDS,
  EventFilters,
  EventListParams,
  EventRegistrationFilters,
  EventRegistrationParams,
  EventStatusFilter,
} from '../application/event-reads';
import { date, fail, oneOf, paging, Q_MAX, RawQuery, text } from './user-list-params';

const STATUSES: readonly EventStatusFilter[] = ['upcoming', 'past', 'cancelled'];
const REGISTRATION_STATUSES = ['CONFIRMED', 'WAITLISTED', 'CANCELLED'] as const;
const BOOLEANS = ['true', 'false'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function search(raw: RawQuery): string | undefined {
  const q = text(raw, 'q');
  if (q !== undefined && q.length > Q_MAX) throw fail('q', 'maxLength', { max: Q_MAX });
  return q;
}

function flag(raw: RawQuery, field: string): boolean | undefined {
  const v = oneOf(raw, field, BOOLEANS);
  return v === undefined ? undefined : v === 'true';
}

/** `q, status, from, to, organizerId, full, hasWaitlist` — the filters of the events list and of its CSV export. */
export function parseEventFilters(raw: RawQuery): EventFilters {
  const out: EventFilters = {};
  const q = search(raw);
  if (q !== undefined) out.q = q;
  const status = oneOf(raw, 'status', STATUSES);
  if (status) out.status = status;
  const from = date(raw, 'from');
  if (from) out.from = from;
  const to = date(raw, 'to');
  if (to) out.to = to;
  const organizerId = text(raw, 'organizerId');
  if (organizerId !== undefined) {
    if (!UUID.test(organizerId)) throw fail('organizerId', 'uuid');
    out.organizerId = organizerId.toLowerCase();
  }
  const full = flag(raw, 'full');
  if (full !== undefined) out.full = full;
  const hasWaitlist = flag(raw, 'hasWaitlist');
  if (hasWaitlist !== undefined) out.hasWaitlist = hasWaitlist;
  return out;
}

/** The events list: filters, `sort` (startsAt | createdAt | title | fillRate), `page` 1–500, `pageSize` 20 | 50 | 100 (R§12). */
export function parseEventList(raw: RawQuery): EventListParams {
  const filters = parseEventFilters(raw);
  const sort = parseSort(text(raw, 'sort'), EVENT_SORT_FIELDS, { field: 'startsAt', dir: 'desc' });
  return { filters, sort, ...paging(raw) };
}

/** `q, status` — the filters of the registrations list and of its CSV export. */
export function parseEventRegistrationFilters(raw: RawQuery): EventRegistrationFilters {
  const out: EventRegistrationFilters = {};
  const q = search(raw);
  if (q !== undefined) out.q = q;
  const status = oneOf(raw, 'status', REGISTRATION_STATUSES);
  if (status) out.status = status;
  return out;
}

/** `GET /admin/events/:id/registrations?q&status&page&pageSize`. */
export function parseEventRegistrationParams(raw: RawQuery): EventRegistrationParams {
  return { ...parseEventRegistrationFilters(raw), ...paging(raw) };
}

/** `GET /admin/events/:id/promotions?page&pageSize`. */
export function parsePromotionParams(raw: RawQuery): { page: number; pageSize: number } {
  return paging(raw);
}

/** `?lang=en|vi` of a CSV export (default `en`, R§13). */
export function parseLang(raw: RawQuery): 'en' | 'vi' {
  const lang = text(raw, 'lang') ?? 'en';
  if (lang !== 'en' && lang !== 'vi') throw fail('lang', 'oneOf', { values: ['en', 'vi'] });
  return lang;
}
