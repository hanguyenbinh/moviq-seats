import { FakeUserReads } from '../../../../test/support/fakes/admin';
import { usersCsvSpec } from './export-users';

/** T100: the `createdTo` filter reaches the EXPORT audit row as an ISO date, like `createdFrom`. */
describe('usersCsvSpec createdTo', () => {
  it('happy: createdFrom and createdTo are both in the audit filters', () => {
    const from = new Date('2026-12-01T00:00:00.000Z');
    const to = new Date('2026-12-02T00:00:00.000Z');
    const spec = usersCsvSpec(new FakeUserReads(), {
      filters: { createdFrom: from, createdTo: to, status: 'DISABLED' },
      sort: { field: 'email', dir: 'desc' },
      lang: 'vi',
      actorId: 'a1',
      requestId: 'req-1',
    });
    expect(spec.audit.after).toEqual({
      filters: { status: 'DISABLED', createdFrom: from.toISOString(), createdTo: to.toISOString() },
      sort: 'email:desc',
      lang: 'vi',
    });
  });
});
