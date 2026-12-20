import { DomainError, FieldError } from '../../shared/domain/domain-error';
import { CancelledBy, Registration } from './registration';

export type EventStatus = 'SCHEDULED' | 'CANCELLED';

export interface EventState {
  id: string;
  title: string;
  startsAt: Date;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: EventStatus;
  cancelledAt: Date | null;
  version: number;
  detailsVersion: number;
  nextSeq: number;
  createdBy: string;
}

export interface EventDraft {
  title: string;
  startsAt: Date;
  capacity: number;
}

/** "≤ 2 years ahead" (R§12) as 2 × 365 days. */
export const MAX_FUTURE_DAYS = 730;

const TITLE_MAX = 200;
const CAPACITY_MIN = 1;
const CAPACITY_MAX = 100000;
const DAY_MS = 24 * 3600 * 1000;
/** ISO-8601 date-time that carries an offset (`Z` or `±hh:mm`), R§12. */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Create rules (data-model.md event, R§12): title 1–200 trimmed, capacity integer 1–100,000, start ISO-8601 with an
 * offset and ≤ 730 days ahead → VALIDATION_FAILED with every bad field; then a start not after `now` → START_IN_PAST.
 */
export function validateNewEvent(input: { title: unknown; startsAt: unknown; capacity: unknown }, now: Date): EventDraft {
  const errors: FieldError[] = [];
  let title = '';
  if (typeof input.title !== 'string') errors.push({ field: 'title', rule: 'string', params: {} });
  else {
    title = input.title.trim();
    if (title.length < 1) errors.push({ field: 'title', rule: 'minLength', params: { min: 1 } });
    else if (title.length > TITLE_MAX) errors.push({ field: 'title', rule: 'maxLength', params: { max: TITLE_MAX } });
  }
  const capacity = input.capacity;
  if (typeof capacity !== 'number' || !Number.isInteger(capacity)) errors.push({ field: 'capacity', rule: 'integer', params: {} });
  else if (capacity < CAPACITY_MIN) errors.push({ field: 'capacity', rule: 'min', params: { min: CAPACITY_MIN } });
  else if (capacity > CAPACITY_MAX) errors.push({ field: 'capacity', rule: 'max', params: { max: CAPACITY_MAX } });
  let startsAt: Date | null = null;
  if (typeof input.startsAt !== 'string' || !ISO_WITH_OFFSET.test(input.startsAt) || Number.isNaN(Date.parse(input.startsAt))) {
    errors.push({ field: 'startsAt', rule: 'dateTime', params: {} });
  } else {
    startsAt = new Date(input.startsAt);
    if (startsAt.getTime() > now.getTime() + MAX_FUTURE_DAYS * DAY_MS) {
      errors.push({ field: 'startsAt', rule: 'maxFuture', params: { days: MAX_FUTURE_DAYS } });
    }
  }
  if (errors.length) throw new DomainError('VALIDATION_FAILED', {}, errors);
  if (startsAt!.getTime() <= now.getTime()) throw new DomainError('START_IN_PAST');
  return { title, startsAt: startsAt!, capacity: capacity as number };
}

export interface EventPatch {
  title?: string;
  startsAt?: Date;
  capacity?: number;
}

export interface EditOutcome extends PromoteOutcome {
  changed: boolean;
}

/**
 * PATCH /admin/events/:id body (R§12): at least one of title, startsAt, capacity; each field follows the create rules
 * (`validateNewEvent`), a start not after `now` → START_IN_PAST.
 */
export function validateEventPatch(input: { title?: unknown; startsAt?: unknown; capacity?: unknown }, now: Date): EventPatch {
  if (input.title === undefined && input.startsAt === undefined && input.capacity === undefined) {
    throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'body', rule: 'atLeastOneField', params: {} }]);
  }
  // A missing field is filled with a value the create rules accept, so only the fields sent can fail.
  const draft = validateNewEvent(
    {
      title: input.title === undefined ? 'x' : input.title,
      capacity: input.capacity === undefined ? 1 : input.capacity,
      startsAt: input.startsAt === undefined ? new Date(now.getTime() + DAY_MS).toISOString() : input.startsAt,
    },
    now,
  );
  return {
    ...(input.title === undefined ? {} : { title: draft.title }),
    ...(input.startsAt === undefined ? {} : { startsAt: draft.startsAt }),
    ...(input.capacity === undefined ? {} : { capacity: draft.capacity }),
  };
}

/** promote(n) promotes at most 50 per tx (R§6). */
export const MAX_PROMOTIONS = 50;
/** Rows a promotion may walk: min(n, 50) + 50 (R§6 row budget). */
export const candidateBudget = (n: number): number => Math.min(n, MAX_PROMOTIONS) + 50;

export interface Candidate {
  registration: Registration;
  userStatus: 'ACTIVE' | 'DISABLED' | 'DELETED';
}

export interface PromoteOutcome {
  promoted: Registration[];
  /** Waitlisted rows of DELETED users, cancelled on the way (USER_DELETED, C20). */
  removed: Registration[];
}

/** Event aggregate (data-model.md event). Later stories add seats, edit and cancel. */
export class Event {
  private constructor(private state: EventState) {}

  static create(p: EventDraft & { id: string; createdBy: string }): Event {
    return new Event({
      id: p.id,
      title: p.title,
      startsAt: p.startsAt,
      capacity: p.capacity,
      confirmedCount: 0,
      waitlistCount: 0,
      status: 'SCHEDULED',
      cancelledAt: null,
      version: 1,
      detailsVersion: 1,
      nextSeq: 1,
      createdBy: p.createdBy,
    });
  }

  static restore(state: EventState): Event {
    return new Event({ ...state });
  }

  snapshot(): EventState {
    return { ...this.state };
  }

  /** Check order on every event write (R§6): cancelled → EVENT_CANCELLED; `now >= starts_at` → EVENT_STARTED. */
  assertOpen(now: Date): void {
    if (this.state.status === 'CANCELLED') throw new DomainError('EVENT_CANCELLED');
    if (now.getTime() >= this.state.startsAt.getTime()) throw new DomainError('EVENT_STARTED');
  }

  /**
   * Sign-up rule (R§6; caller holds the event lock): an active spot → alreadySignedUp, nothing changes; else a new row
   * with `seq = next_seq++`, CONFIRMED iff `confirmed_count < capacity AND waitlist_count = 0` (FR-010, CT-25), else
   * WAITLISTED; `version + 1`. A cancelled own spot is not active, so re-sign-up gets a new row (FR-013).
   */
  signUp(p: { registrationId: string; userId: string; now: Date; active: Registration | null }): {
    alreadySignedUp: boolean;
    registration: Registration;
  } {
    this.assertOpen(p.now);
    const s = this.state;
    if (p.active) {
      const a = p.active.snapshot();
      if (a.eventId !== s.id || a.userId !== p.userId || a.status === 'CANCELLED') {
        throw new Error('signUp: active spot does not belong to this event and user');
      }
      return { alreadySignedUp: true, registration: p.active };
    }
    const confirmed = s.confirmedCount < s.capacity && s.waitlistCount === 0;
    const registration = Registration.restore({
      id: p.registrationId,
      eventId: s.id,
      userId: p.userId,
      status: confirmed ? 'CONFIRMED' : 'WAITLISTED',
      seq: s.nextSeq,
      confirmedAt: confirmed ? p.now : null,
      cancelledAt: null,
    });
    s.nextSeq += 1;
    if (confirmed) s.confirmedCount += 1;
    else s.waitlistCount += 1;
    s.version += 1;
    return { alreadySignedUp: false, registration };
  }

  /**
   * "Free a seat" (R§6; caller holds the event lock): cancelled → EVENT_CANCELLED; started → EVENT_STARTED; no active
   * spot → NOT_SIGNED_UP. The row becomes CANCELLED; a CONFIRMED row frees a seat and promote(1) runs over `candidates`
   * (FR-012); a WAITLISTED row only leaves the line. `version + 1` once.
   */
  cancelSpot(p: { registration: Registration | null; now: Date; by: CancelledBy; byUserId: string | null; candidates: Candidate[] }): PromoteOutcome & {
    cancelled: Registration;
  } {
    this.assertOpen(p.now);
    const s = this.state;
    if (!p.registration || p.registration.snapshot().status === 'CANCELLED') throw new DomainError('NOT_SIGNED_UP');
    const r = p.registration.snapshot();
    if (r.eventId !== s.id) throw new Error('cancelSpot: registration of another event');
    p.registration.cancel(p.now, p.by, p.byUserId);
    let out: PromoteOutcome = { promoted: [], removed: [] };
    if (r.status === 'CONFIRMED') {
      s.confirmedCount -= 1;
      out = this.walk(1, p.now, p.candidates);
    } else {
      s.waitlistCount -= 1;
    }
    s.version += 1;
    return { cancelled: p.registration, ...out };
  }

  /**
   * Admin edit (R§6 capacity change; caller holds the event lock, `If-Match` already checked): cancelled → EVENT_CANCELLED;
   * started → EVENT_STARTED; capacity below `confirmed_count` → CAPACITY_BELOW_CONFIRMED `{confirmed}`. Values equal to the
   * current ones change nothing. Else `details_version + 1`, `version + 1` once; a capacity increase promotes over `candidates`.
   */
  edit(p: { patch: EventPatch; now: Date; candidates: Candidate[] }): EditOutcome {
    this.assertOpen(p.now);
    const s = this.state;
    const { title, startsAt, capacity } = p.patch;
    if (capacity !== undefined && capacity < s.confirmedCount) throw new DomainError('CAPACITY_BELOW_CONFIRMED', { confirmed: s.confirmedCount });
    const changed =
      (title !== undefined && title !== s.title) ||
      (startsAt !== undefined && startsAt.getTime() !== s.startsAt.getTime()) ||
      (capacity !== undefined && capacity !== s.capacity);
    if (!changed) return { changed: false, promoted: [], removed: [] };
    const grew = capacity !== undefined && capacity > s.capacity;
    if (title !== undefined) s.title = title;
    if (startsAt !== undefined) s.startsAt = startsAt;
    if (capacity !== undefined) s.capacity = capacity;
    // The walk itself stops at the free seats and at MAX_PROMOTIONS; the rest is the sweeper's (R§6).
    const out = grew ? this.walk(s.capacity - s.confirmedCount, p.now, p.candidates) : { promoted: [], removed: [] };
    s.detailsVersion += 1;
    s.version += 1;
    return { changed: true, ...out };
  }

  /**
   * Admin cancel (R§6; caller holds the event lock): cancelled → EVENT_CANCELLED; started → EVENT_STARTED. SCHEDULED →
   * CANCELLED, counters 0, `version + 1` and `details_version + 1`. Returns the counters it had.
   */
  cancelEvent(now: Date): { confirmed: number; waitlisted: number } {
    this.assertOpen(now);
    const s = this.state;
    const had = { confirmed: s.confirmedCount, waitlisted: s.waitlistCount };
    Object.assign(s, { status: 'CANCELLED', cancelledAt: now, confirmedCount: 0, waitlistCount: 0 });
    s.version += 1;
    s.detailsVersion += 1;
    return had;
  }

  /** promote(n) on its own (sweeper, capacity increase): `version + 1` only when something changed. */
  promote(p: { n: number; now: Date; candidates: Candidate[] }): PromoteOutcome {
    const out = this.walk(p.n, p.now, p.candidates);
    if (out.promoted.length || out.removed.length) this.state.version += 1;
    return out;
  }

  /**
   * promote(n) of R§6: walk the candidates in `seq` order, at most `candidateBudget(n)` rows; a DELETED user's row is
   * cancelled (USER_DELETED); else (ACTIVE or DISABLED, C20) CONFIRMED while a seat is free, at most min(n, 50).
   */
  private walk(n: number, now: Date, candidates: Candidate[]): PromoteOutcome {
    const s = this.state;
    for (const c of candidates) {
      const r = c.registration.snapshot();
      if (r.eventId !== s.id || r.status !== 'WAITLISTED') throw new Error('promote: candidate is not a waitlisted row of this event');
    }
    const ordered = [...candidates].sort((a, b) => a.registration.snapshot().seq - b.registration.snapshot().seq);
    const limit = Math.min(n, MAX_PROMOTIONS);
    const out: PromoteOutcome = { promoted: [], removed: [] };
    let walked = 0;
    for (const c of ordered) {
      if (out.promoted.length >= limit || s.confirmedCount >= s.capacity || walked >= candidateBudget(n)) break;
      walked += 1;
      if (c.userStatus === 'DELETED') {
        c.registration.cancel(now, 'USER_DELETED', null);
        s.waitlistCount -= 1;
        out.removed.push(c.registration);
        continue;
      }
      c.registration.confirm(now);
      s.waitlistCount -= 1;
      s.confirmedCount += 1;
      out.promoted.push(c.registration);
    }
    return out;
  }
}
