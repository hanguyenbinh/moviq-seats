import { EntityManager } from '@mikro-orm/postgresql';
import { attachEm } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { EventEntity } from './persistence/event.entity';
import { PgEventReads } from './pg-event-reads';

/** Review finding A3: a deleted user is `name: null, deleted: true`, never the stored placeholder (contracts/api.md:9; data-model.md:25). */
describe('PgEventReads: deleted users', () => {
  const users = [
    { id: 'live', name: 'Ann', status: 'ACTIVE' },
    { id: 'gone', name: 'Deleted user', status: 'DELETED' },
  ];
  const em = {
    findOne: async (entity: unknown) => (entity === EventEntity ? null : null),
    find: async (entity: unknown, where: { status?: string }) => {
      if (entity === UserEntity) return users;
      return where.status === 'CONFIRMED'
        ? [
            { id: 'r1', userId: 'live', confirmedAt: new Date('2026-12-01T00:00:00Z') },
            { id: 'r2', userId: 'gone', confirmedAt: new Date('2026-12-02T00:00:00Z') },
          ]
        : [
            { userId: 'live', seq: 1 },
            { userId: 'gone', seq: 2 },
          ];
    },
  } as unknown as EntityManager;
  const scope = attachEm({ kind: 'read' } as never, em);
  const reads = new PgEventReads();

  it('attendees: live name kept, deleted → name null + deleted true', async () => {
    const rows = await reads.attendees(scope, 'e', undefined, 10);
    expect(rows.map((r) => ({ name: r.name, deleted: r.deleted }))).toEqual([
      { name: 'Ann', deleted: undefined },
      { name: null, deleted: true },
    ]);
  });

  it('waitlist: deleted → name null + deleted true', async () => {
    const rows = await reads.waitlist(scope, 'e', undefined, 10);
    expect(rows.map((r) => ({ name: r.name, deleted: r.deleted }))).toEqual([
      { name: 'Ann', deleted: undefined },
      { name: null, deleted: true },
    ]);
  });

  it('userName (promotedName): live → name, deleted → null', async () => {
    expect(await reads.userName(scope, 'live')).toBe('Ann');
    expect(await reads.userName(scope, 'gone')).toBeNull();
  });
});
