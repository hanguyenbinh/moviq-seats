import { DomainError } from '../../shared/domain/domain-error';
import { candidateBudget, Event, EventState, MAX_PROMOTIONS } from './event';
import { Registration, RegistrationState } from './registration';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const state = (o: Partial<EventState> = {}): EventState => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: new Date('2026-12-20T10:00:00.000Z'),
  capacity: 2,
  confirmedCount: 2,
  waitlistCount: 2,
  status: 'SCHEDULED',
  cancelledAt: null,
  version: 9,
  detailsVersion: 1,
  nextSeq: 5,
  createdBy: 'org',
  ...o,
});
const reg = (o: Partial<RegistrationState>) =>
  Registration.restore({ id: 'r', eventId: 'e1', userId: 'u', status: 'CONFIRMED', seq: 1, confirmedAt: NOW, cancelledAt: null, ...o });
const waiting = (seq: number, userStatus: 'ACTIVE' | 'DISABLED' | 'DELETED' = 'ACTIVE') => ({
  registration: reg({ id: `w${seq}`, userId: `wu${seq}`, status: 'WAITLISTED', seq, confirmedAt: null }),
  userStatus,
});
/** A fresh row per use: cancelSpot mutates the registration it is given. */
const fresh = () => reg({ id: 'r1', userId: 'u1', seq: 1 });

/** T075: cancel and promote (R§6, FR-011, FR-012, C20). */
describe('Event.cancelSpot / promote', () => {
  it('happy: cancel CONFIRMED → my row CANCELLED by SELF; waitlist #1 (lowest seq) CONFIRMED; counters; version + 1 once', () => {
    const e = Event.restore(state());
    const out = e.cancelSpot({ registration: fresh(), now: NOW, by: 'SELF', byUserId: null, candidates: [waiting(4), waiting(3)] });
    expect(out.cancelled.snapshot()).toMatchObject({ id: 'r1', status: 'CANCELLED', cancelledAt: NOW, cancelledBy: 'SELF', cancelledByUserId: null });
    expect(out.promoted.map((r) => r.snapshot())).toEqual([
      expect.objectContaining({ id: 'w3', status: 'CONFIRMED', confirmedAt: NOW }),
    ]);
    expect(out.removed).toEqual([]);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 2, waitlistCount: 1, version: 10, nextSeq: 5 });
  });

  it('happy: cancel CONFIRMED with an empty waitlist → a free seat, nobody promoted', () => {
    const e = Event.restore(state({ waitlistCount: 0 }));
    const out = e.cancelSpot({ registration: fresh(), now: NOW, by: 'SELF', byUserId: null, candidates: [] });
    expect(out.promoted).toEqual([]);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 1, waitlistCount: 0, version: 10 });
  });

  it('happy: cancel WAITLISTED → nobody promoted even with candidates; waitlist_count - 1', () => {
    const e = Event.restore(state());
    const me = reg({ id: 'w3', userId: 'u1', status: 'WAITLISTED', seq: 3, confirmedAt: null });
    const out = e.cancelSpot({ registration: me, now: NOW, by: 'SELF', byUserId: null, candidates: [waiting(4)] });
    expect(out.promoted).toEqual([]);
    expect(out.cancelled.snapshot().status).toBe('CANCELLED');
    expect(e.snapshot()).toMatchObject({ confirmedCount: 2, waitlistCount: 1, version: 10 });
  });

  it('edge: a DISABLED candidate is promoted; a DELETED one is cancelled (USER_DELETED) and the next one taken (C20)', () => {
    const e = Event.restore(state({ waitlistCount: 3 }));
    const out = e.cancelSpot({ registration: fresh(), now: NOW, by: 'SELF', byUserId: null, candidates: [waiting(3, 'DELETED'), waiting(4, 'DISABLED'), waiting(5)] });
    expect(out.removed.map((r) => r.snapshot())).toEqual([
      expect.objectContaining({ id: 'w3', status: 'CANCELLED', cancelledBy: 'USER_DELETED', cancelledAt: NOW }),
    ]);
    expect(out.promoted.map((r) => r.snapshot().id)).toEqual(['w4']);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 2, waitlistCount: 1 });
  });

  it('edge: an admin removal records the admin (cancelled_by ADMIN, cancelled_by_user_id)', () => {
    const e = Event.restore(state({ waitlistCount: 0 }));
    const out = e.cancelSpot({ registration: fresh(), now: NOW, by: 'ADMIN', byUserId: 'a1', candidates: [] });
    expect(out.cancelled.snapshot()).toMatchObject({ cancelledBy: 'ADMIN', cancelledByUserId: 'a1' });
  });

  it('negative: no spot or an already cancelled spot → NOT_SIGNED_UP; nothing changes', () => {
    const e = Event.restore(state());
    expect(() => e.cancelSpot({ registration: null, now: NOW, by: 'SELF', byUserId: null, candidates: [] })).toThrow(new DomainError('NOT_SIGNED_UP'));
    expect(() =>
      e.cancelSpot({ registration: reg({ status: 'CANCELLED' }), now: NOW, by: 'SELF', byUserId: null, candidates: [] }),
    ).toThrow(new DomainError('NOT_SIGNED_UP'));
    expect(e.snapshot()).toEqual(state());
  });

  it('negative: started → EVENT_STARTED; a cancelled event → EVENT_CANCELLED, checked before started', () => {
    expect(() =>
      Event.restore(state({ startsAt: NOW })).cancelSpot({ registration: fresh(), now: NOW, by: 'SELF', byUserId: null, candidates: [] }),
    ).toThrow(new DomainError('EVENT_STARTED'));
    expect(() =>
      Event.restore(state({ startsAt: NOW, status: 'CANCELLED' })).cancelSpot({ registration: null, now: NOW, by: 'SELF', byUserId: null, candidates: [] }),
    ).toThrow(new DomainError('EVENT_CANCELLED'));
  });

  it('validation: a spot or candidate of another event, or a non-waitlisted candidate, is a bug → throws', () => {
    const e = Event.restore(state());
    expect(() => e.cancelSpot({ registration: reg({ eventId: 'e2' }), now: NOW, by: 'SELF', byUserId: null, candidates: [] })).toThrow();
    const other = { registration: reg({ id: 'x', eventId: 'e2', status: 'WAITLISTED', confirmedAt: null }), userStatus: 'ACTIVE' as const };
    expect(() => e.promote({ n: 1, now: NOW, candidates: [other] })).toThrow();
    expect(() => e.promote({ n: 1, now: NOW, candidates: [{ registration: fresh(), userStatus: 'ACTIVE' }] })).toThrow();
  });

  it('edge: promote(n) fills at most the free seats and at most 50 per call (MAX_PROMOTIONS)', () => {
    const many = Array.from({ length: 120 }, (_, i) => waiting(i + 10));
    const e = Event.restore(state({ capacity: 200, confirmedCount: 0, waitlistCount: 120 }));
    const out = e.promote({ n: 80, now: NOW, candidates: many });
    expect(MAX_PROMOTIONS).toBe(50);
    expect(out.promoted).toHaveLength(50);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 50, waitlistCount: 70, version: 10 });

    const tight = Event.restore(state({ capacity: 3, confirmedCount: 1, waitlistCount: 5 }));
    const five = Array.from({ length: 5 }, (_, i) => waiting(i + 10));
    expect(tight.promote({ n: 50, now: NOW, candidates: five }).promoted).toHaveLength(2);
  });

  it('edge: the row budget (min(n, 50) + 50 rows) stops a walk through many deleted users', () => {
    expect(candidateBudget(1)).toBe(51);
    expect(candidateBudget(80)).toBe(100);
    const rows = [...Array.from({ length: 60 }, (_, i) => waiting(i + 10, 'DELETED')), waiting(99)];
    const e = Event.restore(state({ capacity: 5, confirmedCount: 4, waitlistCount: 61 }));
    const out = e.promote({ n: 1, now: NOW, candidates: rows });
    expect(out.removed).toHaveLength(51);
    expect(out.promoted).toEqual([]);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 4, waitlistCount: 10 });
  });

  it('edge: promote with nothing to do → no change, version unchanged', () => {
    const e = Event.restore(state());
    expect(e.promote({ n: 1, now: NOW, candidates: [waiting(3)] })).toEqual({ promoted: [], removed: [] });
    expect(e.snapshot()).toEqual(state());
  });

  it('validation: a row cannot be cancelled twice, and only a waitlisted row can be confirmed (Registration guards)', () => {
    const r = fresh();
    expect(() => r.confirm(NOW)).toThrow('only a waitlisted row can be promoted');
    r.cancel(NOW, 'SELF', null);
    expect(() => r.cancel(NOW, 'SELF', null)).toThrow('registration already cancelled');
  });
});
