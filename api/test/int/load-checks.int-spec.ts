import { v7 as uuidv7 } from 'uuid';
import { checkInvariants } from '../../src/load/check-invariants';
import { checkL1 } from '../../src/load/check-l1';
import { checkL2 } from '../../src/load/check-l2';
import { checkL4 } from '../../src/load/check-l4';
import { checkLag } from '../../src/load/check-lag';
import { pendingEvents, waitDrained } from '../../src/load/drain';
import { planFor, ScenarioPlan } from '../../src/load/plan';
import { readEvent } from '../../src/load/reads';
import { buildRecords, writeRecords } from '../../src/load/setup';
import { NotificationEntity } from '../../src/notifications/infrastructure/persistence/notification.entity';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { resetDb, testEm } from '../support/db';

/** T141: the load tools read real rows through the ORM (R§18, R§20); the setup rows are a valid app state. */
describe('load setup and checks (R§18)', () => {
  const now = new Date();
  beforeEach(async () => {
    await resetDb();
  });

  const load = async (plan: ScenarioPlan) => {
    const rec = buildRecords(plan, uuidv7, now);
    await writeRecords(await testEm(), rec, 'x');
    return rec;
  };

  /** L1 / L4 plans with the end state they expect: the first `capacity` users seated, the rest waiting. */
  const withEndState = (name: 'L1' | 'L4'): ScenarioPlan => {
    const plan = planFor(name);
    const users = plan.groups.find((g) => g.name === 'users')!.count;
    const e = plan.events[0];
    return { ...plan, events: [{ ...e, confirmed: { group: 'users', from: 0, count: e.capacity }, waitlisted: { group: 'users', from: e.capacity, count: users - e.capacity } }] };
  };

  it('happy: the L2 start state passes check-invariants and reads back as 500 + 1,500 in their groups', async () => {
    await load(planFor('L2'));
    const em = await testEm();
    await expect(checkInvariants(em)).resolves.toEqual([]);
    const { event, rows } = await readEvent(em, 'Load hot');
    expect(event).toMatchObject({ capacity: 500, confirmedCount: 500, waitlistCount: 1500 });
    expect(rows.filter((r) => r.group === 'confirmed' && r.status === 'CONFIRMED')).toHaveLength(500);
    expect(rows.filter((r) => r.group === 'waitlisted' && r.status === 'WAITLISTED')).toHaveLength(1500);
    // Not the L2 end state yet: no cancel, no promotion, no newcomer.
    const lines = await checkL2(em);
    expect(lines).toEqual(expect.arrayContaining([expect.stringMatching(/^cancelled: 0\/300/), expect.stringMatching(/^newcomers-with-a-row: 0\/500/)]));
  }, 60_000);

  it('happy: check-l1 passes on the L1 end state and fails when a seat goes to a late user', async () => {
    await load(withEndState('L1'));
    const em = await testEm();
    await expect(checkL1(em)).resolves.toEqual([]);
    const { rows } = await readEvent(em, 'Load hot');
    const waiting = rows.filter((r) => r.status === 'WAITLISTED')[0];
    const seated = rows.filter((r) => r.status === 'CONFIRMED')[0];
    // Swap the statuses: a waiting row now holds a seat below a confirmed seq.
    const fresh = await testEm();
    const { RegistrationEntity } = await import('../../src/events/infrastructure/persistence/registration.entity');
    (await fresh.findOneOrFail(RegistrationEntity, waiting.id)).status = 'CONFIRMED';
    (await fresh.findOneOrFail(RegistrationEntity, seated.id)).status = 'WAITLISTED';
    await fresh.flush();
    expect((await checkL1(await testEm())).some((l) => l.startsWith('seat-jump'))).toBe(true);
  }, 60_000);

  it('happy: check-l4 counts the sign-up outbox events of the event rows only', async () => {
    const rec = await load(withEndState('L4'));
    const em = await testEm();
    expect(await checkL4(em)).toEqual([expect.stringMatching(/^sign-up-outbox-events: 0\/1000/)]);
    for (const r of rec.registrations) {
      em.create(OutboxEventEntity, {
        aggregateType: 'registration',
        aggregateId: r.id,
        type: r.status === 'CONFIRMED' ? 'RegistrationConfirmed' : 'RegistrationWaitlisted',
        payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } },
        occurredAt: now,
        pendingDeliveries: 0,
        doneAt: now,
      });
    }
    // An unrelated event on another aggregate must not count.
    em.create(OutboxEventEntity, { aggregateType: 'registration', aggregateId: uuidv7(), type: 'RegistrationConfirmed', payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } }, occurredAt: now, pendingDeliveries: 0, doneAt: now });
    await em.flush();
    await expect(checkL4(await testEm())).resolves.toEqual([]);
  }, 60_000);

  it('check-lag: reads notification lag and dead deliveries; empty = violation', async () => {
    const rec = await load({ ...planFor('L1'), events: [] });
    const em = await testEm();
    await expect(checkLag(em)).resolves.toEqual(['lag: no notifications to measure']);
    for (let i = 0; i < 20; i++) {
      em.create(NotificationEntity, {
        id: uuidv7(),
        userId: rec.users[i].id,
        kind: 'CONFIRMED',
        messageKey: 'k',
        params: {},
        occurredAt: new Date(now.getTime() - 100),
        createdAt: new Date(now.getTime() + (i === 19 ? 6000 : 50)),
      });
    }
    await em.flush();
    // 19 of 20 fast, 1 slow: p95 (nearest rank 19th) is still fast.
    await expect(checkLag(await testEm())).resolves.toEqual([]);
    const outbox = em.create(OutboxEventEntity, { aggregateType: 'a', aggregateId: 'x', type: 'T', payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } }, occurredAt: now, pendingDeliveries: 1 });
    await em.flush();
    em.create(OutboxDeliveryEntity, { outboxId: outbox.id, consumer: 'notify', availableAt: now, deadAt: now });
    await em.flush();
    await expect(checkLag(await testEm())).resolves.toEqual(['dead-deliveries: 1']);
  });

  it('drain: pending deliveries time out with a line, then drain to zero', async () => {
    const em = await testEm();
    const outbox = em.create(OutboxEventEntity, { aggregateType: 'a', aggregateId: 'x', type: 'T', payload: { v: 1, data: {}, meta: { correlationId: 'c', aggregateVersion: 1 } }, occurredAt: now, pendingDeliveries: 1 });
    await em.flush();
    await expect(pendingEvents(await testEm())).resolves.toBe(1);
    await expect(waitDrained(await testEm(), 50, 10)).resolves.toEqual([expect.stringMatching(/^not-drained: 1 /)]);
    const fresh = await testEm();
    const row = await fresh.findOneOrFail(OutboxEventEntity, outbox.id);
    row.pendingDeliveries = 0;
    row.doneAt = now;
    await fresh.flush();
    await expect(waitDrained(await testEm(), 50, 10)).resolves.toEqual([]);
  });

  it('negative: readEvent refuses a title that is missing or ambiguous', async () => {
    await expect(readEvent(await testEm(), 'Load hot')).rejects.toThrow(/found 0/);
  });
});
