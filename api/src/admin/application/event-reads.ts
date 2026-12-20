import { ReadScope } from '../../shared/application/unit-of-work';
import { PromotionReason } from '../../events/application/registration.repository';

export type EventSortField = 'startsAt' | 'createdAt' | 'title' | 'fillRate';
export const EVENT_SORT_FIELDS: readonly EventSortField[] = ['startsAt', 'createdAt', 'title', 'fillRate'];

/** `upcoming` / `past` exclude cancelled events; `cancelled` shows only cancelled ones (R§13). */
export type EventStatusFilter = 'upcoming' | 'past' | 'cancelled';

/** List filters shared by the events list and its CSV export (contracts/api.md §Admin). */
export interface EventFilters {
  /** ≤ 100 chars; matched literally (LIKE wildcards escaped) against the title. */
  q?: string;
  status?: EventStatusFilter;
  /** `starts_at >=`, inclusive. */
  from?: Date;
  /** `starts_at <`, exclusive. */
  to?: Date;
  organizerId?: string;
  /** `confirmed_count >= capacity` (true) or `<` (false). */
  full?: boolean;
  /** `waitlist_count > 0` (true) or `= 0` (false). */
  hasWaitlist?: boolean;
}

export interface EventSort {
  field: EventSortField;
  dir: 'asc' | 'desc';
}

export interface EventListParams {
  filters: EventFilters;
  sort: EventSort;
  page: number;
  pageSize: number;
}

export interface EventListRow {
  id: string;
  title: string;
  startsAt: Date;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  organizerId: string;
  /** null when the organizer is DELETED. */
  organizerName: string | null;
  createdAt: Date;
}

export interface EventDetailRow extends EventListRow {
  version: number;
  detailsVersion: number;
}

export type RegistrationStatusFilter = 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';

export interface EventRegistrationFilters {
  /** ≤ 100 chars; matched literally against the user's name and email. */
  q?: string;
  status?: RegistrationStatusFilter;
}

export interface EventRegistrationParams extends EventRegistrationFilters {
  page: number;
  pageSize: number;
}

export interface EventRegistrationRow {
  id: string;
  userId: string;
  name: string;
  email: string;
  userStatus: 'ACTIVE' | 'DISABLED' | 'DELETED';
  status: RegistrationStatusFilter;
  /** 1-based, WAITLISTED rows only. */
  position?: number;
  createdAt: Date;
}

export interface PromotionRowRead {
  registrationId: string;
  name: string;
  userStatus: 'ACTIVE' | 'DISABLED' | 'DELETED';
  reason: PromotionReason;
  createdAt: Date;
}

export interface UserNameRead {
  name: string;
  status: 'ACTIVE' | 'DISABLED' | 'DELETED';
}

/** event / registration / promotion reads of the admin console (R§20: ORM only, in infrastructure). Every sort ends with `id`. */
export interface AdminEventReads {
  list(scope: ReadScope, params: EventListParams, now: Date): Promise<{ rows: EventListRow[]; total: number }>;
  /** Rows matching the filters, at most `limit` (CSV probe `LIMIT 50001`, R§13). */
  countUpTo(scope: ReadScope, filters: EventFilters, now: Date, limit: number): Promise<number>;
  /** One CSV batch: same filters and order as the list, by offset inside the export snapshot. */
  slice(scope: ReadScope, filters: EventFilters, sort: EventSort, now: Date, offset: number, limit: number): Promise<EventListRow[]>;
  find(scope: ReadScope, id: string): Promise<EventDetailRow | null>;
  /** null when the event does not exist. Ordered by `seq`. */
  registrations(scope: ReadScope, eventId: string, params: EventRegistrationParams): Promise<{ rows: EventRegistrationRow[]; total: number } | null>;
  /** null when the event does not exist. */
  countRegistrationsUpTo(scope: ReadScope, eventId: string, filters: EventRegistrationFilters, limit: number): Promise<number | null>;
  sliceRegistrations(
    scope: ReadScope,
    eventId: string,
    filters: EventRegistrationFilters,
    offset: number,
    limit: number,
  ): Promise<EventRegistrationRow[]>;
  /** null when the event does not exist. Newest first. */
  promotions(scope: ReadScope, eventId: string, p: { page: number; pageSize: number }): Promise<{ rows: PromotionRowRead[]; total: number } | null>;
  /** Name and status of each user that exists. */
  userNames(scope: ReadScope, ids: string[]): Promise<Map<string, UserNameRead>>;
  /** 1 + the WAITLISTED rows of the event with a lower `seq` (R§6). */
  waitlistPosition(scope: ReadScope, eventId: string, seq: number): Promise<number>;
}

/** Nest injection token of the adapter (module files wire it). */
export const ADMIN_EVENT_READS = Symbol('AdminEventReads');
