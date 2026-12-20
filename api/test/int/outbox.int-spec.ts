import { v7 as uuidv7 } from 'uuid';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { flush } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 3600 * 1000;

/** T017: transactional outbox and relay (R§7). Relays are started by the spec; relay lease 2 s, poll 50 ms. */
describe('outbox + relay', () => {
  let t: TestApp;
  let user: string;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    Object.assign(t.probe, { failNext: 0, continueNext: 0, handled: [], logLines: [], effectError: undefined });
    t.probeLong.failing = false;
    await resetDb();
    await flush();
    user = (await insertUser()).id;
  });

  const probe = () => t.http().post(`/api/test/probe/${uuidv7()}`).set('x-test-user', user).set('Idempotency-Key', ik());
  const events = async () => (await testEm()).find(OutboxEventEntity, {}, { orderBy: { id: 'asc' } });
  const deliveries = async (where: Partial<OutboxDeliveryEntity> = {}) =>
    (await testEm()).find(OutboxDeliveryEntity, where, { orderBy: { outboxId: 'asc', consumer: 'asc' } });
  const waitFor = async (cond: () => Promise<boolean>, ms = 5000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error('waitFor timed out');
      await sleep(25);
    }
  };

  it('happy: effect, outbox event and deliveries commit together; only subscribed consumers get a delivery', async () => {
    expect((await probe()).status).toBe(201);
    const [ev] = await events();
    expect(ev.type).toBe('ProbeHappened');
    expect(ev.pendingDeliveries).toBe(2);
    expect(ev.doneAt).toBeNull();
    expect((await deliveries()).map((d) => d.consumer)).toEqual(['probe', 'probe-long']);
  });

  it('negative: a rolled-back effect leaves no outbox event and no delivery', async () => {
    t.probe.effectError = 'EVENT_STARTED';
    expect((await probe()).status).toBe(409);
    expect(await events()).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
  });

  it('happy: a relay delivers to each consumer, acks, and sets done_at once pending reaches 0 (CT-17)', async () => {
    for (let i = 0; i < 5; i++) await probe();
    t.startRelay('relay-a');
    await t.drain();
    for (const ev of await events()) {
      expect(ev.pendingDeliveries).toBe(0);
      expect(ev.doneAt).not.toBeNull();
    }
    expect((await deliveries()).every((d) => d.deliveredAt !== null && d.attempts === 0)).toBe(true);
    expect(t.probe.handled).toHaveLength(5);
  });

  it('edge: failure → attempts + 1 and backoff min(2^n s, 5 min)', async () => {
    t.probe.failNext = 1;
    await probe();
    const before = Date.now();
    t.startRelay('relay-a');
    await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].attempts === 1);
    const [d] = await deliveries({ consumer: 'probe' });
    expect(d.lastError).toContain('probe failure');
    expect(d.firstFailedAt).not.toBeNull();
    const delay = d.availableAt.getTime() - before;
    expect(delay).toBeGreaterThan(1500);
    expect(delay).toBeLessThan(3000);
    await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deliveredAt !== null, 6000);
  }, 10000);

  it('edge: an 8-attempt consumer is dead after its 8th failure', async () => {
    t.probe.failNext = 100;
    await probe();
    const [ev] = await events();
    await t.fastForward(ev.id, 'probe', { attempts: 7 });
    t.startRelay('relay-a');
    await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deadAt !== null);
    const [d] = await deliveries({ consumer: 'probe' });
    expect(d.attempts).toBe(8);
    // research.md:202: a dead delivery counts as done; once probe-long acks, the event is done.
    await t.drain();
    const [e] = await events();
    expect(e.pendingDeliveries).toBe(0);
    expect(e.doneAt).not.toBeNull();
  });

  it('edge: a long-lived consumer is dead only after 24 h of failure (first_failed_at), not after 8 attempts', async () => {
    t.probeLong.failing = true;
    await probe();
    await probe();
    const [a, b] = await events();
    await t.fastForward(a.id, 'probe-long', { attempts: 20, firstFailedAt: new Date(Date.now() - DAY - 60000) });
    await t.fastForward(b.id, 'probe-long', { attempts: 20, firstFailedAt: new Date(Date.now() - 60000) });
    t.startRelay('relay-a');
    await waitFor(async () => (await deliveries({ outboxId: a.id, consumer: 'probe-long' }))[0].deadAt !== null);
    await sleep(300);
    const [db] = await deliveries({ outboxId: b.id, consumer: 'probe-long' });
    expect(db.deadAt).toBeNull();
    expect(db.attempts).toBeGreaterThan(20);
  });

  it('edge: two relays → each delivery dispatched once (SKIP LOCKED + lease)', async () => {
    for (let i = 0; i < 20; i++) await probe();
    t.startRelay('relay-a');
    t.startRelay('relay-b');
    await t.drain();
    const ids = t.probe.handled.map((h) => h.event.outboxId);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
  });

  it('edge: a failing consumer never delays another consumer', async () => {
    t.probe.failNext = 100;
    await probe();
    t.startRelay('relay-a');
    await waitFor(async () => (await deliveries({ consumer: 'probe-long' }))[0].deliveredAt !== null, 1000);
    expect((await deliveries({ consumer: 'probe' }))[0].deliveredAt).toBeNull();
  });

  it('happy: resetDelivery → done_at NULL, pending + 1, first_failed_at cleared, delivered again (CT-18)', async () => {
    t.probe.failNext = 100;
    await probe();
    const [ev] = await events();
    await t.fastForward(ev.id, 'probe', { attempts: 7 });
    t.startRelay('relay-a');
    await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deadAt !== null);
    await t.drain();
    t.probe.failNext = 0;
    expect(await t.outboxOps.resetDelivery(ev.id, 'probe')).toBe('reset');
    const [d] = await deliveries({ consumer: 'probe' });
    expect(d.firstFailedAt).toBeNull();
    await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deliveredAt !== null);
    const [after] = await events();
    expect(after.pendingDeliveries).toBe(0);
    expect(after.doneAt).not.toBeNull();
  });

  it('negative: resetDelivery of a delivered row → not-failed; of an unknown row → not-found', async () => {
    await probe();
    t.startRelay('relay-a');
    await t.drain();
    const [ev] = await events();
    expect(await t.outboxOps.resetDelivery(ev.id, 'probe')).toBe('not-failed');
    expect(await t.outboxOps.resetDelivery('999999', 'probe')).toBe('not-found');
  });

  it('edge: retention deletes only events done > 7 days ago and keeps events with a dead delivery (CT-23)', async () => {
    await probe();
    await probe();
    // Deliver the first two events, then stop the relay before the event that must die is written.
    const first = t.startRelay('relay-a');
    await t.drain();
    await first.stop();
    t.probe.failNext = 100;
    await probe();
    const [old, recent, withDead] = await events();
    await t.fastForward(withDead.id, 'probe', { attempts: 7 });
    t.startRelay('relay-b');
    await waitFor(async () => (await deliveries({ outboxId: withDead.id, consumer: 'probe' }))[0].deadAt !== null);
    await t.drain();
    const em = await testEm();
    await em.nativeUpdate(OutboxEventEntity, { id: old.id }, { doneAt: new Date(Date.now() - 8 * DAY) });
    await em.nativeUpdate(OutboxEventEntity, { id: recent.id }, { doneAt: new Date(Date.now() - 6 * DAY) });
    expect(await t.outboxOps.runRetention()).toBe(1);
    expect((await events()).map((e) => e.id)).toEqual([recent.id, withDead.id]);
    expect(await deliveries({ outboxId: old.id })).toHaveLength(0);
  });

  it('edge: lease expires mid-dispatch → relay-b dispatches; relay-a late ack changes nothing (CT-26)', async () => {
    const p = t.hooks.pause('beforeDispatch', { instance: 'relay-a' });
    await probe();
    t.startRelay('relay-a');
    await p.reached;
    await sleep(2300); // RELAY_LEASE_MS = 2000
    t.startRelay('relay-b');
    await waitFor(async () => (await deliveries()).every((d) => d.deliveredAt !== null));
    const deliveredAt = (await deliveries()).map((d) => d.deliveredAt!.getTime());
    p.release();
    await sleep(300);
    const after = await deliveries();
    expect(after.map((d) => d.deliveredAt!.getTime())).toEqual(deliveredAt);
    const [ev] = await events();
    expect(ev.pendingDeliveries).toBe(0);
    expect(ev.doneAt).not.toBeNull();
  }, 15000);

  it('edge: a late failure from a relay that lost its lease changes nothing (lease_token)', async () => {
    const p = t.hooks.pause('beforeDispatch', { instance: 'relay-a' });
    await probe();
    t.startRelay('relay-a');
    await p.reached;
    await sleep(2300);
    t.startRelay('relay-b');
    await waitFor(async () => (await deliveries()).every((d) => d.deliveredAt !== null));
    t.probe.failNext = 1;
    t.probeLong.failing = true;
    p.release();
    await sleep(300);
    for (const d of await deliveries()) {
      expect(d.deliveredAt).not.toBeNull();
      expect(d.attempts).toBe(0);
      expect(d.lastError).toBeNull();
    }
  }, 15000);

  it('edge: a "continue" answer re-leases at once with attempts unchanged (paged consumers)', async () => {
    t.probe.continueNext = 2;
    await probe();
    t.startRelay('relay-a');
    await t.drain();
    expect(t.probe.handled).toHaveLength(3);
    const [d] = await deliveries({ consumer: 'probe' });
    expect(d.attempts).toBe(0);
    expect(d.deliveredAt).not.toBeNull();
  });

  it('happy: payload.meta.correlationId = the request id and reaches the consumer (FR-046)', async () => {
    const res = await probe();
    const requestId = res.headers['x-request-id'];
    t.startRelay('relay-a');
    await t.drain();
    const [ev] = await events();
    expect(ev.payload.meta.correlationId).toBe(requestId);
    expect(t.probe.logLines.some((l) => l.includes(`correlationId=${requestId}`))).toBe(true);
  });
});
