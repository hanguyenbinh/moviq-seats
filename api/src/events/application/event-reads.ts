import { ReadScope } from '../../shared/application/unit-of-work';
import { EventSummary } from './event-presenter';

export interface ListRow {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
}

/** `name` is null and `deleted` true for a deleted user (contracts/api.md:9); '' only when the user row is gone. */
export interface AttendeeRow {
  name: string | null;
  deleted?: true;
  confirmedAt: string;
  registrationId: string;
}

export interface WaitlistRow {
  name: string | null;
  deleted?: true;
  seq: number;
}

export type RegistrationStatus = 'CONFIRMED' | 'WAITLISTED';

/** Read side of the event module (R§6, R§9 snapshots). ORM only, in infrastructure (R§20). */
export interface EventReads {
  summary(scope: ReadScope, id: string): Promise<EventSummary | null>;
  /** `summary` of many events in one read (the cache misses of one list page); an id that does not exist is absent. */
  summaries(scope: ReadScope, ids: string[]): Promise<Map<string, EventSummary>>;
  /** SCHEDULED events with starts_at > now, by (starts_at, id), after the cursor key. */
  upcoming(scope: ReadScope, now: Date, after: { startsAt: string; id: string } | undefined, limit: number): Promise<ListRow[]>;
  /** CONFIRMED rows by (confirmed_at, id). */
  attendees(scope: ReadScope, eventId: string, after: { at: string; id: string } | undefined, limit: number): Promise<AttendeeRow[]>;
  /** WAITLISTED rows by seq. */
  waitlist(scope: ReadScope, eventId: string, afterSeq: number | undefined, limit: number): Promise<WaitlistRow[]>;
  /** WAITLISTED rows of the event with seq < `seq` (position = 1 + this, R§6). */
  waitlistedBefore(scope: ReadScope, eventId: string, seq: number): Promise<number>;
  /** The caller's non-cancelled registration (at most one: partial unique index). */
  myRegistration(scope: ReadScope, eventId: string, userId: string): Promise<{ status: RegistrationStatus; seq: number } | null>;
  /** event.version and starts_at, read first in a snapshot. */
  head(scope: ReadScope, eventId: string): Promise<{ version: number; startsAt: string } | null>;
  /** A user's display name ('' when the row is gone, null when deleted), for the cancel response (R§5 re-read). */
  userName(scope: ReadScope, userId: string): Promise<string | null>;
}

/** One page; `next` is the sort key of the last item (the web layer encodes it as the cursor) or null. */
export interface Page<T, K = unknown> {
  items: T[];
  next: K | null;
}

/** A decoded cursor and the raw text it came from (part of the cache key). */
export interface CursorArg<K> {
  after: K | undefined;
  raw: string;
}

/** Event cache policy of R§9 (keys, TTLs, names generation, negative cache); adapter in infrastructure. */
export interface EventCachePort {
  summary(
    id: string,
    load: () => Promise<EventSummary | null>,
    opts?: { minVersion?: number },
  ): Promise<{ data: EventSummary; stale: boolean } | null>;
  /** `event:{id}:v{v}:n{ng}:{kind}:{cursor}` — 10 s. */
  page<T, K>(
    id: string,
    version: number,
    kind: 'attendees' | 'waitlist',
    cursorKey: string,
    load: () => Promise<Page<T, K>>,
  ): Promise<Page<T, K>>;
  /** `events:g{gen}:{cursor}` — 30 s: ids and static fields. */
  list<K>(cursorKey: string, load: () => Promise<Page<ListRow, K>>): Promise<Page<ListRow, K>>;
}
