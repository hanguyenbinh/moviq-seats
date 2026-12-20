import { FakeUnitOfWork } from '../../../../test/support/fakes';
import { FakeUserReads } from '../../../../test/support/fakes/admin';
import { GetUserQuery } from './get-user.query';
import { ListUserRegistrationsQuery } from './list-user-registrations.query';
import { ListUsersQuery } from './list-users.query';

const at = new Date('2026-12-19T10:00:00.000Z');

/** T101: the user queries of the admin console (contracts/api.md §Admin; R§13 deleted users). */
describe('admin user queries', () => {
  let reads: FakeUserReads;
  const uow = new FakeUnitOfWork();
  beforeEach(() => {
    reads = new FakeUserReads();
  });

  it('happy: list → {items, page, pageSize, total}; dates as ISO strings; a DELETED user is {name: null, deleted: true}', async () => {
    reads.rows = [
      { id: 'u1', name: 'Lan', email: 'lan@x.co', role: 'USER', status: 'ACTIVE', createdAt: at },
      { id: 'u2', name: 'Deleted user', email: 'deleted+u2@invalid', role: 'USER', status: 'DELETED', createdAt: at },
    ];
    const params = { sort: { field: 'name' as const, dir: 'asc' as const }, page: 2, pageSize: 20 };
    const res = await new ListUsersQuery(uow, reads).execute(params);
    expect(reads.listCalls).toEqual([params]);
    expect(res).toEqual({
      items: [
        { id: 'u1', name: 'Lan', email: 'lan@x.co', role: 'USER', status: 'ACTIVE', createdAt: at.toISOString() },
        { id: 'u2', name: null, deleted: true, email: 'deleted+u2@invalid', role: 'USER', status: 'DELETED', createdAt: at.toISOString() },
      ],
      page: 2,
      pageSize: 20,
      total: 42,
    });
  });

  it('happy: detail → body with detailsVersion and ETag "<detailsVersion>"', async () => {
    reads.details.set('u1', { id: 'u1', name: 'Lan', email: 'lan@x.co', role: 'ADMIN', status: 'ACTIVE', createdAt: at, preferredLocale: 'vi', mustChangePassword: true, detailsVersion: 7 });
    expect(await new GetUserQuery(uow, reads).execute('u1')).toEqual({
      etag: '"7"',
      body: { id: 'u1', name: 'Lan', email: 'lan@x.co', role: 'ADMIN', status: 'ACTIVE', createdAt: at.toISOString(), preferredLocale: 'vi', mustChangePassword: true, detailsVersion: 7 },
    });
  });

  it('edge: detail of a DELETED user → name null, deleted true', async () => {
    reads.details.set('u1', { id: 'u1', name: 'Deleted user', email: 'deleted+u1@invalid', role: 'USER', status: 'DELETED', createdAt: at, preferredLocale: null, mustChangePassword: false, detailsVersion: 2 });
    expect((await new GetUserQuery(uow, reads).execute('u1')).body).toMatchObject({ name: null, deleted: true, status: 'DELETED' });
  });

  it('negative: detail and registrations of an unknown user → NOT_FOUND', async () => {
    await expect(new GetUserQuery(uow, reads).execute('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(new ListUserRegistrationsQuery(uow, reads).execute('nope', { page: 1, pageSize: 20 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('happy: registrations → page with ISO dates; position only on waitlisted rows', async () => {
    reads.regs.set('u1', {
      total: 2,
      rows: [
        { id: 'r1', eventId: 'e1', eventTitle: 'Meetup', status: 'WAITLISTED', position: 3, createdAt: at },
        { id: 'r2', eventId: 'e2', eventTitle: 'Party', status: 'CONFIRMED', createdAt: at },
      ],
    });
    expect(await new ListUserRegistrationsQuery(uow, reads).execute('u1', { status: undefined, page: 1, pageSize: 50 })).toEqual({
      items: [
        { id: 'r1', eventId: 'e1', eventTitle: 'Meetup', status: 'WAITLISTED', position: 3, createdAt: at.toISOString() },
        { id: 'r2', eventId: 'e2', eventTitle: 'Party', status: 'CONFIRMED', createdAt: at.toISOString() },
      ],
      page: 1,
      pageSize: 50,
      total: 2,
    });
  });
});
