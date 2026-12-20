import { DomainError } from '../../shared/domain/domain-error';
import { parseRegistrationParams, parseUserFilters, parseUserList } from './user-list-params';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect((e as DomainError).code).toBe('VALIDATION_FAILED');
    return (e as DomainError).fields;
  }
  throw new Error('expected VALIDATION_FAILED');
};

/** T102: query bounds of the users list (R§12: q ≤ 100, page 1–500, pageSize 20|50|100, sort allow-list). */
describe('user list params', () => {
  it('happy: defaults → page 1, pageSize 20, createdAt desc, no filters', () => {
    expect(parseUserList({})).toEqual({ sort: { field: 'createdAt', dir: 'desc' }, page: 1, pageSize: 20 });
  });

  it('happy: every filter parsed; dates are ISO-8601 with an offset', () => {
    expect(
      parseUserList({
        q: 'lan',
        role: 'ADMIN',
        status: 'DELETED',
        createdFrom: '2026-12-01T00:00:00+07:00',
        createdTo: '2026-12-02T00:00:00Z',
        sort: 'email:asc',
        page: '3',
        pageSize: '100',
      }),
    ).toEqual({
      q: 'lan',
      role: 'ADMIN',
      status: 'DELETED',
      createdFrom: new Date('2026-12-01T00:00:00+07:00'),
      createdTo: new Date('2026-12-02T00:00:00Z'),
      sort: { field: 'email', dir: 'asc' },
      page: 3,
      pageSize: 100,
    });
  });

  it('edge: an empty q or filter is absent', () => {
    expect(parseUserFilters({ q: '', role: '', status: '' })).toEqual({});
  });

  it('validation: bad values name their field and rule', () => {
    expect(fieldsOf(() => parseUserList({ q: 'x'.repeat(101) }))).toEqual([{ field: 'q', rule: 'maxLength', params: { max: 100 } }]);
    expect(fieldsOf(() => parseUserList({ role: 'ROOT' }))).toEqual([{ field: 'role', rule: 'oneOf', params: { values: ['USER', 'ADMIN'] } }]);
    expect(fieldsOf(() => parseUserList({ status: 'GONE' }))).toEqual([
      { field: 'status', rule: 'oneOf', params: { values: ['ACTIVE', 'DISABLED', 'DELETED'] } },
    ]);
    expect(fieldsOf(() => parseUserList({ createdFrom: '2026-12-01' }))).toEqual([{ field: 'createdFrom', rule: 'dateTime', params: {} }]);
    expect(fieldsOf(() => parseUserList({ createdTo: '2026-13-45T00:00:00Z' }))).toEqual([{ field: 'createdTo', rule: 'dateTime', params: {} }]);
    expect(fieldsOf(() => parseUserList({ pageSize: '25' }))).toEqual([{ field: 'pageSize', rule: 'oneOf', params: { values: [20, 50, 100] } }]);
    expect(fieldsOf(() => parseUserList({ page: '501' }))).toEqual([{ field: 'page', rule: 'max', params: { max: 500 } }]);
    expect(fieldsOf(() => parseUserList({ page: '0' }))).toEqual([{ field: 'page', rule: 'min', params: { min: 1 } }]);
    expect(fieldsOf(() => parseUserList({ sort: 'role:asc' }))).toEqual([{ field: 'sort', rule: 'sort', params: {} }]);
    expect(fieldsOf(() => parseUserList({ q: ['a', 'b'] }))).toEqual([{ field: 'q', rule: 'string', params: {} }]);
  });

  it('happy: registrations params → status, page, pageSize', () => {
    expect(parseRegistrationParams({ status: 'WAITLISTED', page: '2', pageSize: '50' })).toEqual({ status: 'WAITLISTED', page: 2, pageSize: 50 });
    expect(parseRegistrationParams({})).toEqual({ page: 1, pageSize: 20 });
    expect(fieldsOf(() => parseRegistrationParams({ status: 'X' }))).toEqual([
      { field: 'status', rule: 'oneOf', params: { values: ['CONFIRMED', 'WAITLISTED', 'CANCELLED'] } },
    ]);
  });
});
