import { DomainError } from '../../shared/domain/domain-error';
import { Event, EventState, validateEventPatch } from './event';
import { Registration, RegistrationState } from './registration';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const state = (o: Partial<EventState> = {}): EventState => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: new Date('2026-12-20T10:00:00.000Z'),
  capacity: 2,
  confirmedCount: 2,
  waitlistCount: 3,
  status: 'SCHEDULED',
  cancelledAt: null,
  version: 9,
  detailsVersion: 4,
  nextSeq: 6,
  createdBy: 'org',
  ...o,
});
const waiting = (seq: number, userStatus: 'ACTIVE' | 'DISABLED' | 'DELETED' = 'ACTIVE') => ({
  registration: Registration.restore({
    id: `w${seq}`,
    eventId: 'e1',
    userId: `wu${seq}`,
    status: 'WAITLISTED',
    seq,
    confirmedAt: null,
    cancelledAt: null,
  } as RegistrationState),
  userStatus,
});
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089: admin edit and cancel of an event (R§6 capacity change and cancel event, R§12, R§13). */
describe('validateEventPatch', () => {
  it('happy: only the fields sent come back, trimmed, start parsed', () => {
    expect(validateEventPatch({ title: '  New  ' }, NOW)).toEqual({ title: 'New' });
    expect(validateEventPatch({ capacity: 7, startsAt: '2026-12-25T10:00:00Z' }, NOW)).toEqual({
      capacity: 7,
      startsAt: new Date('2026-12-25T10:00:00Z'),
    });
  });

  it('validation: an empty patch → atLeastOneField on body', () => {
    expect(() => validateEventPatch({}, NOW)).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED', fields: [{ field: 'body', rule: 'atLeastOneField', params: {} }] }),
    );
  });

  it('validation: every bad field is reported with the create rules (title, capacity, startsAt)', () => {
    try {
      validateEventPatch({ title: '   ', capacity: 0, startsAt: 'tomorrow' }, NOW);
      throw new Error('expected a throw');
    } catch (e) {
      expect((e as DomainError).code).toBe('VALIDATION_FAILED');
      expect((e as DomainError).fields).toEqual([
        { field: 'title', rule: 'minLength', params: { min: 1 } },
        { field: 'capacity', rule: 'min', params: { min: 1 } },
        { field: 'startsAt', rule: 'dateTime', params: {} },
      ]);
    }
  });

  it('edge: a start not after now → START_IN_PAST; more than 730 days ahead → maxFuture', () => {
    expect(codeOf(() => validateEventPatch({ startsAt: '2026-12-19T10:00:00Z' }, NOW))).toBe('START_IN_PAST');
    expect(codeOf(() => validateEventPatch({ startsAt: '2029-12-19T10:00:00Z' }, NOW))).toBe('VALIDATION_FAILED');
  });
});

describe('Event.edit', () => {
  it('happy: title and start change → details_version + 1, version + 1 once, nothing promoted', () => {
    const e = Event.restore(state());
    const out = e.edit({ patch: { title: 'Renamed', startsAt: new Date('2026-12-22T10:00:00Z') }, now: NOW, candidates: [] });
    expect(out).toEqual({ changed: true, promoted: [], removed: [] });
    expect(e.snapshot()).toMatchObject({ title: 'Renamed', startsAt: new Date('2026-12-22T10:00:00Z'), detailsVersion: 5, version: 10 });
  });

  it('happy: capacity up promotes the waitlist head by seq in the same edit; one version bump', () => {
    const e = Event.restore(state());
    const out = e.edit({ patch: { capacity: 4 }, now: NOW, candidates: [waiting(5), waiting(3), waiting(4)] });
    expect(out.changed).toBe(true);
    expect(out.promoted.map((r) => r.snapshot().id)).toEqual(['w3', 'w4']);
    expect(e.snapshot()).toMatchObject({ capacity: 4, confirmedCount: 4, waitlistCount: 1, detailsVersion: 5, version: 10 });
  });

  it('edge: capacity + 120 promotes at most 50 (R§6); the rest is left to the sweeper', () => {
    const candidates = Array.from({ length: 100 }, (_, i) => waiting(i + 1));
    const e = Event.restore(state({ capacity: 2, confirmedCount: 2, waitlistCount: 200, nextSeq: 300 }));
    const out = e.edit({ patch: { capacity: 122 }, now: NOW, candidates });
    expect(out.promoted).toHaveLength(50);
    expect(e.snapshot()).toMatchObject({ capacity: 122, confirmedCount: 52, waitlistCount: 150 });
  });

  it('edge: a DELETED waitlisted user is cancelled on the way (USER_DELETED), not promoted', () => {
    const e = Event.restore(state({ waitlistCount: 2 }));
    const out = e.edit({ patch: { capacity: 3 }, now: NOW, candidates: [waiting(1, 'DELETED'), waiting(2, 'DISABLED')] });
    expect(out.removed.map((r) => r.snapshot())).toEqual([expect.objectContaining({ id: 'w1', status: 'CANCELLED', cancelledBy: 'USER_DELETED' })]);
    expect(out.promoted.map((r) => r.snapshot().id)).toEqual(['w2']);
    expect(e.snapshot()).toMatchObject({ confirmedCount: 3, waitlistCount: 0 });
  });

  it('happy: capacity down to confirmed_count is allowed; no promotion', () => {
    const e = Event.restore(state({ capacity: 5, confirmedCount: 2, waitlistCount: 0 }));
    const out = e.edit({ patch: { capacity: 2 }, now: NOW, candidates: [] });
    expect(out.changed).toBe(true);
    expect(e.snapshot()).toMatchObject({ capacity: 2, confirmedCount: 2, detailsVersion: 5, version: 10 });
  });

  it('negative: capacity below confirmed_count → CAPACITY_BELOW_CONFIRMED with params.confirmed; nothing changes', () => {
    const e = Event.restore(state({ capacity: 5, confirmedCount: 3, waitlistCount: 0 }));
    expect(() => e.edit({ patch: { capacity: 2 }, now: NOW, candidates: [] })).toThrow(
      expect.objectContaining({ code: 'CAPACITY_BELOW_CONFIRMED', params: { confirmed: 3 } }),
    );
    expect(e.snapshot()).toMatchObject({ capacity: 5, version: 9, detailsVersion: 4 });
  });

  it('negative: check order cancelled → EVENT_CANCELLED, then started → EVENT_STARTED, before the capacity rule', () => {
    const cancelledPast = Event.restore(state({ status: 'CANCELLED', startsAt: new Date('2026-12-18T10:00:00Z') }));
    expect(codeOf(() => cancelledPast.edit({ patch: { capacity: 1 }, now: NOW, candidates: [] }))).toBe('EVENT_CANCELLED');
    const started = Event.restore(state({ startsAt: new Date('2026-12-19T10:00:00Z') }));
    expect(codeOf(() => started.edit({ patch: { capacity: 1 }, now: NOW, candidates: [] }))).toBe('EVENT_STARTED');
  });

  it('edge: values equal to the current ones change nothing (no version bump, changed false)', () => {
    const e = Event.restore(state());
    const out = e.edit({ patch: { title: 'Meetup', capacity: 2, startsAt: new Date('2026-12-20T10:00:00.000Z') }, now: NOW, candidates: [] });
    expect(out).toEqual({ changed: false, promoted: [], removed: [] });
    expect(e.snapshot()).toMatchObject({ version: 9, detailsVersion: 4 });
  });
});

describe('Event.cancelEvent', () => {
  it('happy: SCHEDULED → CANCELLED, counters 0, both versions + 1, returns the counters it had', () => {
    const e = Event.restore(state({ confirmedCount: 2, waitlistCount: 3 }));
    expect(e.cancelEvent(NOW)).toEqual({ confirmed: 2, waitlisted: 3 });
    expect(e.snapshot()).toMatchObject({ status: 'CANCELLED', cancelledAt: NOW, confirmedCount: 0, waitlistCount: 0, version: 10, detailsVersion: 5 });
  });

  it('negative: an already cancelled event → EVENT_CANCELLED (also when it is past); a started one → EVENT_STARTED', () => {
    const cancelledPast = Event.restore(state({ status: 'CANCELLED', startsAt: new Date('2026-12-18T10:00:00Z') }));
    expect(codeOf(() => cancelledPast.cancelEvent(NOW))).toBe('EVENT_CANCELLED');
    const started = Event.restore(state({ startsAt: new Date('2026-12-19T10:00:00Z') }));
    expect(codeOf(() => started.cancelEvent(NOW))).toBe('EVENT_STARTED');
    expect(started.snapshot()).toMatchObject({ status: 'SCHEDULED', version: 9 });
  });
});
