import { FakeUserReads } from '../../../../test/support/fakes/admin';
import { FakeUnitOfWork } from '../../../../test/support/fakes';
import { REDACTED } from '../audit';
import { usersCsvSpec } from './export-users';

const at = new Date('2026-12-19T10:00:00.000Z');

/** T100/T102: the users CSV (R§13): columns, the localized deleted label, the EXPORT audit row. */
describe('usersCsvSpec', () => {
  const sort = { field: 'name' as const, dir: 'asc' as const };
  const make = (reads: FakeUserReads, filters = {}) => usersCsvSpec(reads, { filters, sort, lang: 'en', actorId: 'a1', requestId: 'req-1' });

  it('happy: cells are id, name, email, role, status, ISO date; a DELETED user shows the localized label', () => {
    const spec = make(new FakeUserReads());
    const labels = { columns: [], deleted: 'Deleted user' };
    expect(spec.cells({ id: 'u1', name: 'Lan', email: 'l@x.co', role: 'USER', status: 'ACTIVE', createdAt: at }, labels)).toEqual([
      'u1', 'Lan', 'l@x.co', 'USER', 'ACTIVE', '2026-12-19T10:00:00.000Z',
    ]);
    expect(spec.cells({ id: 'u2', name: 'Deleted user', email: 'deleted+u2@invalid', role: 'USER', status: 'DELETED', createdAt: at }, { columns: [], deleted: 'Người dùng đã xóa' })[1]).toBe('Người dùng đã xóa');
  });

  it('happy: the audit row is EXPORT on users with the filters, the search text redacted', () => {
    const spec = make(new FakeUserReads(), { q: 'lan@x.co', role: 'ADMIN', createdFrom: at });
    expect(spec.audit).toEqual({
      actorId: 'a1',
      action: 'EXPORT',
      targetType: 'users',
      targetId: null,
      before: null,
      after: { filters: { q: REDACTED, role: 'ADMIN', createdFrom: at.toISOString() }, sort: 'name:asc', lang: 'en' },
      requestId: 'req-1',
    });
    expect([spec.table, spec.fileName, spec.lang]).toEqual(['users', 'users.csv', 'en']);
  });

  it('happy: probe and slice read through the filters', async () => {
    const reads = new FakeUserReads();
    reads.rows = [{ id: 'u1', name: 'A', email: 'a@x.co', role: 'USER', status: 'ACTIVE', createdAt: at }];
    const spec = make(reads);
    const scope = new FakeUnitOfWork().read();
    expect(await spec.probe(scope, 50001)).toBe(1);
    expect(await spec.slice(scope, 0, 1000)).toEqual(reads.rows);
  });
});
