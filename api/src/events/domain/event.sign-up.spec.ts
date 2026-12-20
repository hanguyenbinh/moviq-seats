import { DomainError } from '../../shared/domain/domain-error';
import { Event, EventState } from './event';
import { Registration } from './registration';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const state = (o: Partial<EventState> = {}): EventState => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: new Date('2026-12-20T10:00:00.000Z'),
  capacity: 2,
  confirmedCount: 0,
  waitlistCount: 0,
  status: 'SCHEDULED',
  cancelledAt: null,
  version: 4,
  detailsVersion: 1,
  nextSeq: 7,
  createdBy: 'org',
  ...o,
});
const spot = (o: Partial<ReturnType<Registration['snapshot']>> = {}) =>
  Registration.restore({ id: 'r0', eventId: 'e1', userId: 'u1', status: 'CONFIRMED', seq: 3, confirmedAt: NOW, cancelledAt: null, ...o });

/** T067: sign-up rule (R§6, FR-010, FR-013, FR-014, CT-25). */
describe('Event.signUp', () => {
  it('happy: a free seat and an empty waitlist → CONFIRMED with seq = next_seq; counters, next_seq and version move', () => {
    const e = Event.restore(state());
    const out = e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: null });
    expect(out.alreadySignedUp).toBe(false);
    expect(out.registration.snapshot()).toEqual({
      id: 'r1', eventId: 'e1', userId: 'u1', status: 'CONFIRMED', seq: 7, confirmedAt: NOW, cancelledAt: null,
    });
    expect(e.snapshot()).toMatchObject({ confirmedCount: 1, waitlistCount: 0, nextSeq: 8, version: 5, detailsVersion: 1 });
  });

  it('happy: capacity 2, three sign-ups → 2 confirmed, the third WAITLISTED', () => {
    const e = Event.restore(state());
    const statuses = ['a', 'b', 'c'].map((u) => e.signUp({ registrationId: `r-${u}`, userId: u, now: NOW, active: null }).registration.snapshot());
    expect(statuses.map((s) => s.status)).toEqual(['CONFIRMED', 'CONFIRMED', 'WAITLISTED']);
    expect(statuses.map((s) => s.seq)).toEqual([7, 8, 9]);
    expect(statuses[2].confirmedAt).toBeNull();
    expect(e.snapshot()).toMatchObject({ confirmedCount: 2, waitlistCount: 1, nextSeq: 10, version: 7 });
  });

  it('edge: a free seat while someone waits → WAITLISTED (no one jumps the line, CT-25)', () => {
    const e = Event.restore(state({ confirmedCount: 1, waitlistCount: 1 }));
    const out = e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: null });
    expect(out.registration.snapshot().status).toBe('WAITLISTED');
    expect(e.snapshot()).toMatchObject({ confirmedCount: 1, waitlistCount: 2 });
  });

  it('negative: a cancelled event → EVENT_CANCELLED, checked before the start time; nothing changes', () => {
    const e = Event.restore(state({ status: 'CANCELLED', cancelledAt: NOW, startsAt: new Date('2026-12-01T00:00:00Z') }));
    expect(() => e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: null })).toThrow(new DomainError('EVENT_CANCELLED'));
    expect(e.snapshot()).toEqual(state({ status: 'CANCELLED', cancelledAt: NOW, startsAt: new Date('2026-12-01T00:00:00Z') }));
  });

  it('negative: now >= starts_at → EVENT_STARTED (the start instant itself counts as started)', () => {
    const e = Event.restore(state({ startsAt: NOW }));
    expect(() => e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: null })).toThrow(new DomainError('EVENT_STARTED'));
    expect(e.snapshot().version).toBe(4);
  });

  it('edge: an active spot → alreadySignedUp with that spot; no new row, counters and version unchanged', () => {
    const e = Event.restore(state({ confirmedCount: 1 }));
    const mine = spot({ status: 'WAITLISTED', confirmedAt: null });
    const out = e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: mine });
    expect(out).toEqual({ alreadySignedUp: true, registration: mine });
    expect(e.snapshot()).toEqual(state({ confirmedCount: 1 }));
  });

  it('validation: an "active" spot of another event or user is a bug → throws', () => {
    const e = Event.restore(state());
    expect(() => e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: spot({ userId: 'u2' }) })).toThrow();
    expect(() => e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: spot({ eventId: 'e2' }) })).toThrow();
    expect(() => e.signUp({ registrationId: 'r1', userId: 'u1', now: NOW, active: spot({ status: 'CANCELLED' }) })).toThrow();
  });

  it('edge: re-sign-up after own cancel (no active spot) → a new row with a new seq at the end (FR-013)', () => {
    const e = Event.restore(state({ confirmedCount: 2, waitlistCount: 3, nextSeq: 12 }));
    const out = e.signUp({ registrationId: 'r-new', userId: 'u1', now: NOW, active: null });
    expect(out.registration.snapshot()).toMatchObject({ id: 'r-new', status: 'WAITLISTED', seq: 12 });
  });
});
