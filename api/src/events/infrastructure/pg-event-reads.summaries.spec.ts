import { EntityManager } from '@mikro-orm/postgresql';
import { attachEm } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { EventEntity } from './persistence/event.entity';
import { PgEventReads } from './pg-event-reads';

const event = (id: string, createdBy: string) => ({
  id,
  title: `T ${id}`,
  startsAt: new Date('2027-01-01T10:00:00.000Z'),
  capacity: 10,
  confirmedCount: 4,
  waitlistCount: 1,
  status: 'SCHEDULED',
  createdBy,
  version: 3,
});

/** Review D2: one read for the summaries of many events (R§9); same fields as `summary`. */
describe('PgEventReads.summaries', () => {
  const finds: Array<{ entity: unknown; where: { id: { $in: string[] } } }> = [];
  const em = {
    find: async (entity: unknown, where: { id: { $in: string[] } }) => {
      finds.push({ entity, where });
      if (entity === EventEntity) return [event('e1', 'u1'), event('e2', 'u2'), event('e3', 'gone')].filter((e) => where.id.$in.includes(e.id));
      return [
        { id: 'u1', name: 'Ann' },
        { id: 'u2', name: 'Bao' },
      ].filter((u) => where.id.$in.includes(u.id));
    },
  } as unknown as EntityManager;
  const scope = attachEm({ kind: 'snapshot' } as never, em);
  const reads = new PgEventReads();

  beforeEach(() => {
    finds.length = 0;
  });

  it('happy: many ids → two queries (events, organizers), a summary per existing event', async () => {
    const found = await reads.summaries(scope, ['e1', 'e2', 'nope']);
    expect(finds.map((f) => f.entity)).toEqual([EventEntity, UserEntity]);
    expect([...found.keys()]).toEqual(['e1', 'e2']);
    expect(found.get('e1')).toEqual({
      id: 'e1',
      title: 'T e1',
      startsAt: '2027-01-01T10:00:00.000Z',
      capacity: 10,
      confirmedCount: 4,
      waitlistCount: 1,
      status: 'SCHEDULED',
      organizerName: 'Ann',
      version: 3,
    });
    expect(found.get('e2')?.organizerName).toBe('Bao');
  });

  it("edge: an organizer row that is gone shows '' (as `summary` does)", async () => {
    expect((await reads.summaries(scope, ['e3'])).get('e3')?.organizerName).toBe('');
  });

  it('edge: duplicate ids are queried once; an empty list reads nothing; no matching event skips the organizer query', async () => {
    await reads.summaries(scope, ['e1', 'e1']);
    expect(finds[0].where.id.$in).toEqual(['e1']);
    finds.length = 0;
    expect((await reads.summaries(scope, [])).size).toBe(0);
    expect((await reads.summaries(scope, ['nope'])).size).toBe(0);
    expect(finds.map((f) => f.entity)).toEqual([EventEntity]);
  });
});
