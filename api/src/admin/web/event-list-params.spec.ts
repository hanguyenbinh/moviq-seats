import { DomainError } from '../../shared/domain/domain-error';
import {
  parseEventFilters,
  parseEventList,
  parseEventRegistrationFilters,
  parseEventRegistrationParams,
  parseLang,
  parsePromotionParams,
} from './event-list-params';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect((e as DomainError).code).toBe('VALIDATION_FAILED');
    return (e as DomainError).fields;
  }
  throw new Error('expected VALIDATION_FAILED');
};
const ORGANIZER = '0198a000-0000-7000-8000-000000000001';

/** T102: query bounds of the events routes (R§12: q ≤ 100, page 1–500, pageSize 20|50|100, sort allow-list). */
describe('event list params', () => {
  it('happy: defaults → page 1, pageSize 20, startsAt desc, no filters', () => {
    expect(parseEventList({})).toEqual({ filters: {}, sort: { field: 'startsAt', dir: 'desc' }, page: 1, pageSize: 20 });
  });

  it('happy: every filter parsed (dates ISO-8601 with an offset; full and hasWaitlist as true | false)', () => {
    expect(
      parseEventList({
        q: 'meet',
        status: 'past',
        from: '2026-12-01T00:00:00+07:00',
        to: '2026-12-02T00:00:00Z',
        organizerId: ORGANIZER,
        full: 'true',
        hasWaitlist: 'false',
        sort: 'fillRate:asc',
        page: '3',
        pageSize: '50',
      }),
    ).toEqual({
      filters: {
        q: 'meet',
        status: 'past',
        from: new Date('2026-12-01T00:00:00+07:00'),
        to: new Date('2026-12-02T00:00:00Z'),
        organizerId: ORGANIZER,
        full: true,
        hasWaitlist: false,
      },
      sort: { field: 'fillRate', dir: 'asc' },
      page: 3,
      pageSize: 50,
    });
  });

  it('edge: empty values are absent; every sort field of the allow-list is accepted', () => {
    expect(parseEventFilters({ q: '', status: '', full: '', hasWaitlist: '', organizerId: '' })).toEqual({});
    for (const f of ['startsAt', 'createdAt', 'title', 'fillRate']) expect(parseEventList({ sort: `${f}:desc` }).sort.field).toBe(f);
  });

  it('validation: bad values name their field and rule', () => {
    expect(fieldsOf(() => parseEventList({ q: 'x'.repeat(101) }))).toEqual([{ field: 'q', rule: 'maxLength', params: { max: 100 } }]);
    expect(fieldsOf(() => parseEventList({ status: 'SCHEDULED' }))).toEqual([
      { field: 'status', rule: 'oneOf', params: { values: ['upcoming', 'past', 'cancelled'] } },
    ]);
    expect(fieldsOf(() => parseEventList({ from: '2026-12-01' }))).toEqual([{ field: 'from', rule: 'dateTime', params: {} }]);
    expect(fieldsOf(() => parseEventList({ to: 'soon' }))).toEqual([{ field: 'to', rule: 'dateTime', params: {} }]);
    expect(fieldsOf(() => parseEventList({ organizerId: 'not-a-uuid' }))).toEqual([{ field: 'organizerId', rule: 'uuid', params: {} }]);
    expect(fieldsOf(() => parseEventList({ full: 'yes' }))).toEqual([{ field: 'full', rule: 'oneOf', params: { values: ['true', 'false'] } }]);
    expect(fieldsOf(() => parseEventList({ hasWaitlist: '1' }))).toEqual([{ field: 'hasWaitlist', rule: 'oneOf', params: { values: ['true', 'false'] } }]);
    expect(fieldsOf(() => parseEventList({ sort: 'capacity:asc' }))).toEqual([{ field: 'sort', rule: 'sort', params: {} }]);
    expect(fieldsOf(() => parseEventList({ pageSize: '25' }))).toEqual([{ field: 'pageSize', rule: 'oneOf', params: { values: [20, 50, 100] } }]);
    expect(fieldsOf(() => parseEventList({ page: '501' }))).toEqual([{ field: 'page', rule: 'max', params: { max: 500 } }]);
    expect(fieldsOf(() => parseEventList({ q: ['a', 'b'] }))).toEqual([{ field: 'q', rule: 'string', params: {} }]);
  });

  it('happy: registration params → q, status, page, pageSize; promotions params → page, pageSize', () => {
    expect(parseEventRegistrationParams({ q: 'lan', status: 'WAITLISTED', page: '2', pageSize: '100' })).toEqual({
      q: 'lan',
      status: 'WAITLISTED',
      page: 2,
      pageSize: 100,
    });
    expect(parseEventRegistrationParams({})).toEqual({ page: 1, pageSize: 20 });
    expect(parseEventRegistrationFilters({ q: '', status: 'CANCELLED' })).toEqual({ status: 'CANCELLED' });
    expect(parsePromotionParams({ page: '4', pageSize: '50' })).toEqual({ page: 4, pageSize: 50 });
    expect(parsePromotionParams({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('validation: registration filters', () => {
    expect(fieldsOf(() => parseEventRegistrationParams({ status: 'X' }))).toEqual([
      { field: 'status', rule: 'oneOf', params: { values: ['CONFIRMED', 'WAITLISTED', 'CANCELLED'] } },
    ]);
    expect(fieldsOf(() => parseEventRegistrationParams({ q: 'x'.repeat(101) }))).toEqual([{ field: 'q', rule: 'maxLength', params: { max: 100 } }]);
    expect(fieldsOf(() => parsePromotionParams({ page: '0' }))).toEqual([{ field: 'page', rule: 'min', params: { min: 1 } }]);
  });

  it('lang: en | vi, default en, empty is absent; anything else → oneOf', () => {
    expect([parseLang({}), parseLang({ lang: '' }), parseLang({ lang: 'en' }), parseLang({ lang: 'vi' })]).toEqual(['en', 'en', 'en', 'vi']);
    expect(fieldsOf(() => parseLang({ lang: 'fr' }))).toEqual([{ field: 'lang', rule: 'oneOf', params: { values: ['en', 'vi'] } }]);
  });
});
