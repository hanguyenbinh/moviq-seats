import { DomainError } from '../../shared/domain/domain-error';
import { Event, MAX_FUTURE_DAYS, validateNewEvent } from './event';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const DAY = 24 * 3600 * 1000;
const ok = { title: 'Meetup', startsAt: '2026-12-25T19:00:00+07:00', capacity: 50 };

const fail = (input: Record<string, unknown>): DomainError => {
  try {
    validateNewEvent({ ...ok, ...input }, NOW);
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    return e as DomainError;
  }
  throw new Error('expected a DomainError');
};

/** T052: event create rules (data-model.md event, R§12). */
describe('Event.create', () => {
  it('happy: a valid input → draft with a Date start; create → SCHEDULED with zero counters and versions 1', () => {
    const draft = validateNewEvent(ok, NOW);
    expect(draft).toEqual({ title: 'Meetup', startsAt: new Date('2026-12-25T12:00:00.000Z'), capacity: 50 });
    expect(Event.create({ id: 'e1', createdBy: 'u1', ...draft }).snapshot()).toEqual({
      id: 'e1',
      title: 'Meetup',
      startsAt: new Date('2026-12-25T12:00:00.000Z'),
      capacity: 50,
      confirmedCount: 0,
      waitlistCount: 0,
      status: 'SCHEDULED',
      cancelledAt: null,
      version: 1,
      detailsVersion: 1,
      nextSeq: 1,
      createdBy: 'u1',
    });
  });

  it('validation: title 1–200 (trimmed)', () => {
    expect(fail({ title: '   ' }).fields).toEqual([{ field: 'title', rule: 'minLength', params: { min: 1 } }]);
    expect(fail({ title: 'x'.repeat(201) }).fields).toEqual([{ field: 'title', rule: 'maxLength', params: { max: 200 } }]);
    expect(validateNewEvent({ ...ok, title: ` ${'x'.repeat(200)} ` }, NOW).title).toHaveLength(200);
    expect(fail({ title: 5 }).fields).toEqual([{ field: 'title', rule: 'string', params: {} }]);
  });

  it.each([
    [0, 'min', { min: 1 }],
    [1.5, 'integer', {}],
    [100001, 'max', { max: 100000 }],
    ['10', 'integer', {}],
    [null, 'integer', {}],
  ])('validation: capacity %p → %s', (capacity, rule, params) => {
    expect(fail({ capacity }).fields).toEqual([{ field: 'capacity', rule, params }]);
  });

  it('edge: capacity 1 and 100,000 are accepted', () => {
    expect(validateNewEvent({ ...ok, capacity: 1 }, NOW).capacity).toBe(1);
    expect(validateNewEvent({ ...ok, capacity: 100000 }, NOW).capacity).toBe(100000);
  });

  it.each(['2026-12-25T19:00:00', '2026-12-25', 'tomorrow', '', 123])('validation: startsAt %p without an offset or not ISO → dateTime', (startsAt) => {
    expect(fail({ startsAt }).fields).toEqual([{ field: 'startsAt', rule: 'dateTime', params: {} }]);
  });

  it('happy: startsAt with Z, an offset, or milliseconds is accepted', () => {
    for (const s of ['2026-12-25T12:00:00Z', '2026-12-25T12:00:00.123+00:00', '2026-12-25T12:00-05:00']) {
      expect(() => validateNewEvent({ ...ok, startsAt: s }, NOW)).not.toThrow();
    }
  });

  it('negative: a start in the past or right now → START_IN_PAST', () => {
    expect(fail({ startsAt: '2026-12-19T09:59:59Z' }).code).toBe('START_IN_PAST');
    expect(fail({ startsAt: '2026-12-19T10:00:00Z' }).code).toBe('START_IN_PAST');
  });

  it('validation: more than 2 years ahead → maxFuture; exactly the limit is accepted', () => {
    const limit = new Date(NOW.getTime() + MAX_FUTURE_DAYS * DAY);
    expect(MAX_FUTURE_DAYS).toBe(730);
    expect(() => validateNewEvent({ ...ok, startsAt: limit.toISOString() }, NOW)).not.toThrow();
    expect(fail({ startsAt: new Date(limit.getTime() + 1000).toISOString() }).fields).toEqual([
      { field: 'startsAt', rule: 'maxFuture', params: { days: 730 } },
    ]);
  });

  it('validation: every bad field in one error, before the past-start check', () => {
    const e = fail({ title: '', capacity: 0, startsAt: '2020-01-01T00:00:00Z' });
    expect(e.code).toBe('VALIDATION_FAILED');
    expect(e.fields?.map((f) => f.field)).toEqual(['title', 'capacity']);
  });
});
