import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { flush } from '../support/redis';

const DAY = 24 * 3600 * 1000;
let seq = 0;

/** Review B1: outbox retention does not starve behind dead-parked events and drains in batches (R§7; CT-23). */
describe('outbox retention (real Postgres)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  /** n events done `ageDays` ago; `dead` gives each a dead delivery. Returns their ids, ascending. */
  const seed = async (n: number, ageDays: number, dead: boolean): Promise<string[]> => {
    const em = await testEm();
    const old = new Date(Date.now() - ageDays * DAY);
    // insertMany does not return every generated bigint id, so the rows are read back by a per-call prefix.
    const tag = `seed-${++seq}-`;
    await em.insertMany(
      OutboxEventEntity,
      Array.from({ length: n }, (_, i) => ({
        aggregateType: 'event',
        aggregateId: `${tag}${i}`,
        type: 'EventCreated',
        payload: { v: 1, data: {}, meta: { correlationId: 'r', aggregateVersion: 1 } },
        occurredAt: old,
        pendingDeliveries: 0,
        doneAt: old,
      })),
    );
    const found = await em.find(OutboxEventEntity, { aggregateId: { $like: `${tag}%` } }, { orderBy: { id: 'asc' } });
    const rows = found.map((e) => ({ id: String(e.id) }));
    if (dead) {
      await em.insertMany(
        OutboxDeliveryEntity,
        rows.map((r) => ({ outboxId: r.id, consumer: 'probe', availableAt: old, attempts: 8, deadAt: old })),
      );
    }
    return rows.map((r) => r.id);
  };

  it('negative: 505 old dead-parked events ahead of 3 deletable ones → the 3 are deleted, the dead ones stay', async () => {
    const dead = await seed(505, 8, true);
    const deletable = await seed(3, 8, false);
    expect(await t.outboxOps.runRetention()).toBe(3);
    const em = await testEm();
    expect(await em.count(OutboxEventEntity, { id: { $in: deletable } })).toBe(0);
    expect(await em.count(OutboxEventEntity, { id: { $in: dead } })).toBe(505);
    expect(await em.count(OutboxDeliveryEntity, { deadAt: { $ne: null } })).toBe(505);
  });

  it('happy: more than one batch (1001 old events) is deleted in one run; a 6-day-old event stays', async () => {
    await seed(1001, 8, false);
    const recent = await seed(1, 6, false);
    expect(await t.outboxOps.runRetention()).toBe(1001);
    const em = await testEm();
    expect((await em.find(OutboxEventEntity, {})).map((e) => e.id)).toEqual(recent);
  });
});
