import { MikroORM } from '@mikro-orm/postgresql';
import { FixedClock } from '../../../../test/support/fakes';
import { NO_HOOKS } from '../../application/hooks';
import { Consumer } from '../../application/outbox';
import { Relay } from './relay';

type Call = { entity: string; where: Record<string, unknown>; data: Record<string, unknown> };

/** An in-memory `orm.em` that is just enough for `Relay.tick`: lease, renew, ack and release. */
const fakeOrm = (leasedIds: string[], failOn: (c: Call) => boolean = () => false) => {
  const calls: Call[] = [];
  const em = {
    fork: () => em,
    transactional: async (fn: (e: unknown) => Promise<unknown>) => fn(em),
    find: async () => leasedIds.map((id) => ({ outboxId: id, availableAt: new Date(0), leaseToken: null })),
    findOne: async (entity: { name: string }) =>
      entity.name === 'OutboxEventEntity'
        ? { id: 'x', type: 'EventUpdated', aggregateType: 'event', aggregateId: 'a', payload: {}, occurredAt: new Date(0) }
        : { attempts: 0, firstFailedAt: null, lastError: null, availableAt: new Date(0), leaseToken: 'x' },
    findOneOrFail: async () => ({ pendingDeliveries: 1, doneAt: null }),
    nativeUpdate: async (entity: { name: string }, where: Record<string, unknown>, data: Record<string, unknown>) => {
      const c = { entity: entity.name, where, data };
      calls.push(c);
      if (failOn(c)) throw new Error('db blip');
      return 1;
    },
  };
  return { orm: { em } as unknown as MikroORM, calls };
};

const consumer = (handle: Consumer['handle'] = async () => 'done'): Consumer => ({ name: 'cache-invalidator', deadRule: 'duration', handle });
const IDS = ['o0', 'o1', 'o2', 'o3', 'o4'];

const relay = (orm: MikroORM, warn = jest.fn()) =>
  new Relay(orm, [], NO_HOOKS, new FixedClock(), { instance: 'i1', pollMs: 1, leaseMs: 60_000, batch: () => 5 }, { info: jest.fn(), warn });

const released = (calls: Call[]) => calls.filter((c) => c.data.leaseToken === null).map((c) => c.where.outboxId);
const acked = (calls: Call[]) => calls.filter((c) => c.data.deliveredAt instanceof Date).map((c) => c.where.outboxId);
const rejection = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

/** Review D4: a tick error must not strand the rest of the leased batch for the lease time (R§7). */
describe('Relay.tick: an error in the batch', () => {
  it('negative: the DB fails on the renew of row 2 → rows 2..4 are released at once, rows 0..1 stay acked, the error is rethrown', async () => {
    const { orm, calls } = fakeOrm(IDS, (c) => c.where.outboxId === 'o2' && c.data.availableAt instanceof Date && !('leaseToken' in c.data));
    expect(await rejection(relay(orm).tick(consumer()))).toBe('db blip');
    expect(acked(calls)).toEqual(['o0', 'o1']);
    expect(released(calls)).toEqual(['o2', 'o3', 'o4']);
  });

  it('edge: the guard of a release is the lease token of that row (a row another relay took is not touched)', async () => {
    const { orm, calls } = fakeOrm(IDS, (c) => c.where.outboxId === 'o0' && c.data.availableAt instanceof Date && !('leaseToken' in c.data));
    await rejection(relay(orm).tick(consumer()));
    const rel = calls.filter((c) => c.data.leaseToken === null);
    expect(rel.map((c) => c.where.outboxId)).toEqual(IDS);
    for (const c of rel) expect(c.where).toMatchObject({ consumer: 'cache-invalidator', deliveredAt: null, deadAt: null, leaseToken: expect.any(String) });
  });

  it('negative: the ack of row 1 fails → row 1..4 are released (the consumer is at-least-once, so row 1 repeats)', async () => {
    const { orm, calls } = fakeOrm(IDS, (c) => c.where.outboxId === 'o1' && c.data.deliveredAt instanceof Date);
    expect(await rejection(relay(orm).tick(consumer()))).toBe('db blip');
    expect(acked(calls)).toEqual(['o0', 'o1']);
    expect(released(calls)).toEqual(['o1', 'o2', 'o3', 'o4']);
  });

  it('negative: the release fails too → the original error is rethrown and the release failure is logged', async () => {
    const warn = jest.fn();
    const { orm } = fakeOrm(IDS, (c) => (c.where.outboxId === 'o2' && !('leaseToken' in c.data)) || c.data.leaseToken === null);
    expect(await rejection(relay(orm, warn).tick(consumer()))).toBe('db blip');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('happy: no error → nothing is released; a full batch answers true', async () => {
    const { orm, calls } = fakeOrm(IDS);
    expect(await relay(orm).tick(consumer())).toBe(true);
    expect(released(calls)).toEqual([]);
    expect(acked(calls)).toEqual(IDS);
  });

  it('edge: a consumer that throws is a failed delivery of that row only: the rest of the batch still runs, nothing is released', async () => {
    const { orm, calls } = fakeOrm(IDS);
    let n = 0;
    const handle: Consumer['handle'] = async () => {
      if (n++ === 1) throw new Error('handler failed');
      return 'done';
    };
    expect(await relay(orm).tick(consumer(handle))).toBe(true);
    expect(acked(calls)).toEqual(['o0', 'o2', 'o3', 'o4']);
    expect(released(calls)).toEqual([]);
  });
});
