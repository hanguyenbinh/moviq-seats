import { v7 as uuidv7 } from 'uuid';
import { UserDeletionConsumer } from '../../src/identity/application/user-deletion.consumer';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../../src/events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { DeliveredEvent } from '../../src/shared/application/outbox';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { addRegistration, insertEvent, insertUser, TestUser } from '../support/factories';
import { TestProbeEntity } from '../support/probe/test-probe.entity';
import { flush, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 3600 * 1000;
const PREFIX = 'seats:v1:';

/**
 * T122: the consistency matrix of R§19, one named case per row CT-1…CT-30 (concurrent actors against the real app,
 * Postgres and Redis). Interleavings are forced with the test hooks (T011), not with sleeps, except where a waiter must be
 * "already waiting on a lock" (a 200 ms settle, shorter than LOCK_TIMEOUT_MS = 1000).
 */
describe('consistency matrix (US10, R§19)', () => {
  let t: TestApp;
  let admin: TestUser;
  let retriesAtStart = 0;

  const bearer = (u: TestUser) => `Bearer ${signToken(u)}`;
  // supertest bodies are untyped JSON; each case reads the fields it asserts.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fire = <T extends PromiseLike<unknown>>(req: T) => Promise.resolve(req) as Promise<{ status: number; body: any; headers: Record<string, string> }>;
  const signUp = (eventId: string, u: TestUser, key = ik()) =>
    t.http().post(`/api/events/${eventId}/registrations`).set('Authorization', bearer(u)).set('Idempotency-Key', key);
  const cancel = (eventId: string, u: TestUser, key = ik()) =>
    t.http().delete(`/api/events/${eventId}/registrations/me`).set('Authorization', bearer(u)).set('Idempotency-Key', key);
  const adminSend = (method: 'post' | 'patch' | 'delete', path: string, o: { body?: object; as?: TestUser; ifMatch?: string; key?: string } = {}) => {
    let req = t.http()[method](`/api${path}`).set('Authorization', bearer(o.as ?? admin)).set('Idempotency-Key', o.key ?? ik());
    if (o.ifMatch !== undefined) req = req.set('If-Match', o.ifMatch);
    return o.body === undefined ? req : req.send(o.body);
  };
  const probe = (u: TestUser, probeId = uuidv7(), key = ik()) =>
    t.http().post(`/api/test/probe/${probeId}`).set('Authorization', bearer(u)).set('Idempotency-Key', key).send({});
  const eventRow = async (id: string) => (await testEm()).findOneOrFail(EventEntity, id, { refresh: true });
  const regOf = async (eventId: string, userId: string) =>
    (await testEm()).find(RegistrationEntity, { eventId, userId }, { orderBy: { seq: 'asc' }, refresh: true });
  const userRow = async (id: string) => (await testEm()).findOneOrFail(UserEntity, id, { refresh: true });
  const waitFor = async (cond: () => Promise<boolean>, ms = 5000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error('waitFor timed out');
      await sleep(25);
    }
  };
  const deliveries = async (where: Partial<OutboxDeliveryEntity> = {}) =>
    (await testEm()).find(OutboxDeliveryEntity, where, { orderBy: { outboxId: 'asc', consumer: 'asc' }, refresh: true });
  const outboxEvents = async () => (await testEm()).find(OutboxEventEntity, {}, { orderBy: { id: 'asc' }, refresh: true });

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    Object.assign(t.probe, { failNext: 0, continueNext: 0, handled: [], logLines: [], effectError: undefined, jobRuns: [], jobDurationMs: 0 });
    t.probeLong.failing = false;
    await resetDb();
    await flush();
    admin = await insertUser({ role: 'ADMIN', name: 'Root' });
    retriesAtStart = t.db.deadlockRetries;
  });
  afterEach(() => {
    // No case of the matrix may need a 40P01 retry: the lock order of R§4 prevents the deadlock.
    expect(t.db.deadlockRetries).toBe(retriesAtStart);
  });

  it('CT-1: parallel sign-ups on one event never overbook (event lock + CHECK)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 3 });
    const users = await Promise.all(Array.from({ length: 10 }, () => insertUser()));
    const res = await Promise.all(users.map((u) => fire(signUp(ev.id, u))));
    expect(res.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(res.filter((r) => r.body.status === 'CONFIRMED')).toHaveLength(3);
    expect(res.filter((r) => r.body.status === 'WAITLISTED').map((r) => r.body.position).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 3, waitlistCount: 7, nextSeq: 11 });
  }, 30000);

  it('CT-2: the same user signing up twice in parallel gets one spot (partial unique index)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 5 });
    const u = await insertUser();
    const res = await Promise.all([fire(signUp(ev.id, u)), fire(signUp(ev.id, u))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(res.find((r) => r.status === 200)!.body.alreadySignedUp).toBe(true);
    expect(await regOf(ev.id, u.id)).toHaveLength(1);
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, nextSeq: 2 });
  });

  it('CT-3: two cancels of the same row promote the waitlist head once (event lock, CANCELLED check)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
    for (const u of [a, b, c]) expect((await signUp(ev.id, u)).status).toBe(201);
    const res = await Promise.all([fire(cancel(ev.id, a)), fire(cancel(ev.id, a))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(res.find((r) => r.status === 404)!.body.code).toBe('NOT_SIGNED_UP');
    expect((await regOf(ev.id, b.id))[0].status).toBe('CONFIRMED');
    expect((await regOf(ev.id, c.id))[0].status).toBe('WAITLISTED');
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 1 });
    expect(await (await testEm()).count(PromotionEntity, { eventId: ev.id })).toBe(1);
  });

  it('CT-4: a cancel and a sign-up together never let the newcomer jump the waitlist (R§6)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
    await signUp(ev.id, a);
    await signUp(ev.id, b);
    const res = await Promise.all([fire(cancel(ev.id, a)), fire(signUp(ev.id, c))]);
    expect(res.map((r) => r.status)).toEqual([200, 201]);
    expect((await regOf(ev.id, b.id))[0].status).toBe('CONFIRMED');
    expect((await regOf(ev.id, c.id))[0].status).toBe('WAITLISTED');
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 1 });
  });

  it('CT-5: admin capacity down against sign-ups never goes below confirmed (lock, CHECK, 409), in both orders', async () => {
    // Order 1: the capacity change holds the event lock first → the sign-ups see capacity 3 and wait.
    const ev1 = await insertEvent({ createdBy: admin.id, capacity: 5 });
    for (let i = 0; i < 3; i++) await addRegistration(ev1.id, (await insertUser()).id, 'CONFIRMED');
    const hold = t.hooks.pause('beforeCommit');
    const patch = fire(adminSend('patch', `/admin/events/${ev1.id}`, { body: { capacity: 3 }, ifMatch: '"1"' }));
    await hold.reached;
    const late = [await insertUser(), await insertUser()];
    const signing = late.map((u) => fire(signUp(ev1.id, u)));
    await sleep(200);
    hold.release();
    expect((await patch).status).toBe(200);
    expect((await Promise.all(signing)).map((r) => [r.status, r.body.status])).toEqual([[201, 'WAITLISTED'], [201, 'WAITLISTED']]);
    expect(await eventRow(ev1.id)).toMatchObject({ capacity: 3, confirmedCount: 3, waitlistCount: 2 });

    // Order 2: a sign-up holds the event lock first → the capacity change finds 4 confirmed and is refused.
    const ev2 = await insertEvent({ createdBy: admin.id, capacity: 5 });
    for (let i = 0; i < 3; i++) await addRegistration(ev2.id, (await insertUser()).id, 'CONFIRMED');
    const hold2 = t.hooks.pause('beforeCommit');
    const signing2 = fire(signUp(ev2.id, await insertUser()));
    await hold2.reached;
    const patch2 = fire(adminSend('patch', `/admin/events/${ev2.id}`, { body: { capacity: 3 }, ifMatch: '"1"' }));
    await sleep(200);
    hold2.release();
    expect((await signing2).body.status).toBe('CONFIRMED');
    const refused = await patch2;
    expect([refused.status, refused.body.code]).toEqual([409, 'CAPACITY_BELOW_CONFIRMED']);
    expect(await eventRow(ev2.id)).toMatchObject({ capacity: 5, confirmedCount: 4 });
  });

  it('CT-6: admin capacity up and a cancel together promote each waiting person once (lock, promote(n))', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [a, b, c, d] = [await insertUser(), await insertUser(), await insertUser(), await insertUser()];
    for (const u of [a, b, c, d]) await signUp(ev.id, u);
    const res = await Promise.all([fire(adminSend('patch', `/admin/events/${ev.id}`, { body: { capacity: 2 }, ifMatch: '"1"' })), fire(cancel(ev.id, a))]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect((await regOf(ev.id, b.id))[0].status).toBe('CONFIRMED');
    expect((await regOf(ev.id, c.id))[0].status).toBe('CONFIRMED');
    expect((await regOf(ev.id, d.id))[0].status).toBe('WAITLISTED');
    expect(await eventRow(ev.id)).toMatchObject({ capacity: 2, confirmedCount: 2, waitlistCount: 1 });
    const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
    expect(new Set(promos.map((p) => p.registrationId)).size).toBe(promos.length);
    expect(promos).toHaveLength(2);
  });

  it('CT-7: nothing is written after an admin cancels the event (lock, status check)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 2 });
    const member = await insertUser();
    await signUp(ev.id, member);
    const hold = t.hooks.pause('beforeCommit');
    const cancelling = fire(adminSend('post', `/admin/events/${ev.id}/cancel`));
    await hold.reached;
    const newcomer = await insertUser();
    const racers = [fire(signUp(ev.id, newcomer)), fire(cancel(ev.id, member))];
    await sleep(200);
    hold.release();
    expect((await cancelling).status).toBe(200);
    const [su, ca] = await Promise.all(racers);
    expect([su.status, su.body.code]).toEqual([409, 'EVENT_CANCELLED']);
    expect([ca.status, ca.body.code]).toEqual([409, 'EVENT_CANCELLED']);
    expect(await regOf(ev.id, newcomer.id)).toHaveLength(0);
    // The admin cancel already cancelled the member's own row; the racers wrote nothing more.
    expect((await regOf(ev.id, member.id))[0].status).toBe('CANCELLED');
    expect(await eventRow(ev.id)).toMatchObject({ status: 'CANCELLED', confirmedCount: 0, waitlistCount: 0, nextSeq: 2 });
  });

  it('CT-8: an admin remove and the same person cancelling together free the seat once (lock, CANCELLED check)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [a, b] = [await insertUser(), await insertUser()];
    const ra = await addRegistration(ev.id, a.id, 'CONFIRMED');
    await addRegistration(ev.id, b.id, 'WAITLISTED');
    const res = await Promise.all([fire(adminSend('delete', `/admin/events/${ev.id}/registrations/${ra.id}`)), fire(cancel(ev.id, a))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(res.find((r) => r.status === 404)!.body.code).toBe('NOT_SIGNED_UP');
    expect((await regOf(ev.id, b.id))[0].status).toBe('CONFIRMED');
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 0 });
    expect(await (await testEm()).count(PromotionEntity, { eventId: ev.id })).toBe(1);
  });

  it('CT-9: two admin edits with the same If-Match → one 200, one 412 (details_version)', async () => {
    const ev = await insertEvent({ createdBy: admin.id });
    const res = await Promise.all([
      fire(adminSend('patch', `/admin/events/${ev.id}`, { body: { title: 'First' }, ifMatch: '"1"' })),
      fire(adminSend('patch', `/admin/events/${ev.id}`, { body: { title: 'Second' }, ifMatch: '"1"' })),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 412]);
    expect(res.find((r) => r.status === 412)!.body.code).toBe('VERSION_CONFLICT');
    const row = await eventRow(ev.id);
    expect(row.detailsVersion).toBe(2);
    expect(['First', 'Second']).toContain(row.title);
  });

  it('CT-10: sign-ups between the admin GET and PATCH give no false 412 (details_version ≠ version)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 5 });
    const etag = (await t.http().get(`/api/admin/events/${ev.id}`).set('Authorization', bearer(admin))).headers.etag;
    await Promise.all(Array.from({ length: 3 }, async () => signUp(ev.id, await insertUser())));
    const res = await adminSend('patch', `/admin/events/${ev.id}`, { body: { title: 'Still fine' }, ifMatch: etag });
    expect(res.status).toBe(200);
    expect(await eventRow(ev.id)).toMatchObject({ title: 'Still fine', detailsVersion: 2, confirmedCount: 3 });
  });

  it('CT-11: a user deleted while a promotion waits for the user lock is never promoted (FOR SHARE vs FOR UPDATE)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [a, b] = [await insertUser(), await insertUser()];
    await signUp(ev.id, a);
    await signUp(ev.id, b);
    const hold = t.hooks.pause('beforePromotionUserLock');
    const cancelling = fire(cancel(ev.id, a));
    await hold.reached;
    expect((await adminSend('delete', `/admin/users/${b.id}`)).status).toBe(202);
    hold.release();
    const res = await cancelling;
    expect(res.status).toBe(200);
    expect(res.body.promotedName).toBeNull();
    expect((await userRow(b.id)).status).toBe('DELETED');
    // The deleted candidate is removed from the waitlist, never given the seat.
    expect((await regOf(ev.id, b.id))[0]).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 0, waitlistCount: 0 });
    expect(await (await testEm()).count(PromotionEntity, { eventId: ev.id })).toBe(0);
  });

  it('CT-12: the user-deletion consumer given the same delivery twice at once frees the spot once (skip CANCELLED)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const gone = await insertUser({ status: 'DELETED' });
    const waiter = await insertUser();
    await addRegistration(ev.id, gone.id, 'CONFIRMED');
    await addRegistration(ev.id, waiter.id, 'WAITLISTED');
    const consumer = t.app.get(UserDeletionConsumer);
    const delivery: DeliveredEvent = {
      outboxId: '1',
      type: 'UserDeleted',
      aggregateType: 'user',
      aggregateId: gone.id,
      payload: { v: 1, data: {}, meta: { correlationId: 'ct-12', aggregateVersion: 1 } },
      occurredAt: new Date(),
    };
    expect(await Promise.all([consumer.handle(delivery), consumer.handle(delivery)])).toEqual(['done', 'done']);
    expect(await consumer.handle(delivery)).toBe('done');
    expect((await regOf(ev.id, gone.id))[0]).toMatchObject({ status: 'CANCELLED', cancelledBy: 'USER_DELETED' });
    expect((await regOf(ev.id, waiter.id))[0].status).toBe('CONFIRMED');
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 0 });
    const em = await testEm();
    expect(await em.count(OutboxEventEntity, { type: 'RegistrationCancelled' })).toBe(1);
    expect(await em.count(PromotionEntity, { eventId: ev.id })).toBe(1);
  });

  describe('CT-13: a user disabled while their write waits (actor re-check in the tx)', () => {
    it('sign-up waiting on the event lock → 401 UNAUTHENTICATED, no row, no stored key', async () => {
      const ev = await insertEvent({ createdBy: admin.id, capacity: 5 });
      const [holder, victim] = [await insertUser(), await insertUser()];
      const hold = t.hooks.pause('beforeCommit');
      const first = fire(signUp(ev.id, holder));
      await hold.reached;
      const key = ik();
      const waiting = fire(signUp(ev.id, victim, key));
      await sleep(200);
      expect((await adminSend('post', `/admin/users/${victim.id}/disable`)).status).toBe(200);
      hold.release();
      expect((await first).status).toBe(201);
      const res = await waiting;
      expect([res.status, res.body.code]).toEqual([401, 'UNAUTHENTICATED']);
      expect(await regOf(ev.id, victim.id)).toHaveLength(0);
      expect(await (await testEm()).count(IdempotencyKeyEntity, { userId: victim.id, key })).toBe(0);
      expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 1, nextSeq: 2 });
    });

    it('create event waiting on the user lock (admin disable in flight) → 401 UNAUTHENTICATED, no event row', async () => {
      const victim = await insertUser();
      const hold = t.hooks.pause('afterAuditInsert');
      const disabling = fire(adminSend('post', `/admin/users/${victim.id}/disable`));
      await hold.reached;
      const key = ik();
      const creating = fire(
        t
          .http()
          .post('/api/events')
          .set('Authorization', bearer(victim))
          .set('Idempotency-Key', key)
          .send({ title: 'Late', startsAt: new Date(Date.now() + 7 * DAY).toISOString(), capacity: 5 }),
      );
      await sleep(200);
      hold.release();
      expect((await disabling).status).toBe(200);
      const res = await creating;
      expect([res.status, res.body.code]).toEqual([401, 'UNAUTHENTICATED']);
      expect(await (await testEm()).count(EventEntity, { createdBy: victim.id })).toBe(0);
      expect(await (await testEm()).count(IdempotencyKeyEntity, { userId: victim.id, key })).toBe(0);
    });
  });

  it('CT-14: admin A disables B while B disables A → exactly one wins, one ACTIVE admin remains, no deadlock (both orders)', async () => {
    for (const firstWins of [true, false]) {
      await resetDb();
      const a = await insertUser({ role: 'ADMIN' });
      const b = await insertUser({ role: 'ADMIN' });
      const [first, second] = firstWins ? [a, b] : [b, a];
      const hold = t.hooks.pause('afterAuditInsert');
      const winner = fire(adminSend('post', `/admin/users/${second.id}/disable`, { as: first }));
      await hold.reached;
      const loser = fire(adminSend('post', `/admin/users/${first.id}/disable`, { as: second }));
      await sleep(200);
      hold.release();
      expect((await winner).status).toBe(200);
      const res = await loser;
      expect([res.status, res.body.code]).toEqual([401, 'UNAUTHENTICATED']);
      expect((await userRow(second.id)).status).toBe('DISABLED');
      expect((await userRow(first.id)).status).toBe('ACTIVE');
      expect(await (await testEm()).count(UserEntity, { role: 'ADMIN', status: 'ACTIVE' })).toBe(1);
      expect(await (await testEm()).count(AdminAuditEntity, { action: 'USER_DISABLE' })).toBe(1);
    }
    // Both requests started together (no hook) end the same way.
    await resetDb();
    const [a, b] = [await insertUser({ role: 'ADMIN' }), await insertUser({ role: 'ADMIN' })];
    const res = await Promise.all([fire(adminSend('post', `/admin/users/${b.id}/disable`, { as: a })), fire(adminSend('post', `/admin/users/${a.id}/disable`, { as: b }))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await (await testEm()).count(UserEntity, { role: 'ADMIN', status: 'ACTIVE' })).toBe(1);
  }, 30000);

  it('CT-15: a promotion of two waitlisted admins against the last-admin check → no deadlock (one user lock batch by id)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 1 });
    const [w1, w2] = [await insertUser({ role: 'ADMIN' }), await insertUser({ role: 'ADMIN' })];
    await addRegistration(ev.id, (await insertUser()).id, 'CONFIRMED');
    await addRegistration(ev.id, w1.id, 'WAITLISTED');
    await addRegistration(ev.id, w2.id, 'WAITLISTED');
    const hold = t.hooks.pause('beforeCommit');
    const promoting = fire(adminSend('patch', `/admin/events/${ev.id}`, { body: { capacity: 3 }, ifMatch: '"1"' }));
    await hold.reached;
    const disabling = fire(adminSend('post', `/admin/users/${w2.id}/disable`, { as: w1 }));
    await sleep(200);
    hold.release();
    const patch = await promoting;
    expect(patch.status).toBe(200);
    expect(patch.body.promotedUserIds.sort()).toEqual([w1.id, w2.id].sort());
    expect((await disabling).status).toBe(200);
    expect((await userRow(w2.id)).status).toBe('DISABLED');
    expect((await regOf(ev.id, w1.id))[0].status).toBe('CONFIRMED');
    expect((await regOf(ev.id, w2.id))[0].status).toBe('CONFIRMED');
  });

  it('CT-16: two relays never dispatch one delivery twice (SKIP LOCKED + lease, inbox)', async () => {
    const u = await insertUser();
    for (let i = 0; i < 12; i++) expect((await probe(u)).status).toBe(201);
    const relays = [t.startRelay('relay-a'), t.startRelay('relay-b')];
    try {
      await t.drain();
    } finally {
      await Promise.all(relays.map((r) => r.stop()));
    }
    const seen = t.probe.handled.map((h) => h.event.outboxId);
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
  });

  it('CT-17: every ack lowers pending_deliveries and the last one sets done_at (two consumers acking in parallel)', async () => {
    const u = await insertUser();
    for (let i = 0; i < 6; i++) await probe(u);
    const relays = [t.startRelay('relay-a'), t.startRelay('relay-b')];
    try {
      await t.drain();
    } finally {
      await Promise.all(relays.map((r) => r.stop()));
    }
    const events = await outboxEvents();
    expect(events).toHaveLength(6);
    for (const ev of events) {
      expect(ev.pendingDeliveries).toBe(0);
      expect(ev.doneAt).not.toBeNull();
    }
  });

  it('CT-18: an admin retry of a dead delivery against retention loses nothing (done_at = NULL, pending + 1)', async () => {
    const u = await insertUser();
    t.probe.failNext = 100;
    await probe(u);
    const [ev] = await outboxEvents();
    await t.fastForward(ev.id, 'probe', { attempts: 7 });
    const relay = t.startRelay('relay-a');
    try {
      await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deadAt !== null);
      await t.drain();
      const em = await testEm();
      await em.nativeUpdate(OutboxEventEntity, { id: ev.id }, { doneAt: new Date(Date.now() - 8 * DAY) });
      t.probe.failNext = 0;
      const [reset] = await Promise.all([t.outboxOps.resetDelivery(ev.id, 'probe'), t.outboxOps.runRetention()]);
      expect(reset).toBe('reset');
      const [after] = await outboxEvents();
      expect(after.id).toBe(ev.id);
      await waitFor(async () => (await deliveries({ consumer: 'probe' }))[0].deliveredAt !== null);
      const [done] = await outboxEvents();
      expect(done.pendingDeliveries).toBe(0);
      expect(done.doneAt).not.toBeNull();
    } finally {
      await relay.stop();
    }
  });

  it('CT-19: the same Idempotency-Key in parallel → one effect, the second answers 409 IDEMPOTENCY_IN_PROGRESS', async () => {
    const u = await insertUser();
    const probeId = uuidv7();
    const key = ik();
    const hold = t.hooks.pause('beforeCommit');
    const first = fire(probe(u, probeId, key));
    await hold.reached;
    const second = await probe(u, probeId, key);
    expect([second.status, second.body.code, second.headers['retry-after']]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS', '1']);
    hold.release();
    expect((await first).status).toBe(201);
    expect(await (await testEm()).count(TestProbeEntity, { idemKey: key })).toBe(1);
    const replay = await probe(u, probeId, key);
    expect([replay.status, replay.headers['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await (await testEm()).count(TestProbeEntity, { idemKey: key })).toBe(1);
  });

  it('CT-20: a request that lost its lease cannot commit its effect after the take-over (0 rows → rollback)', async () => {
    const u = await insertUser();
    const probeId = uuidv7();
    const key = ik();
    const hold = t.hooks.pause('beforeCommit');
    const old = fire(probe(u, probeId, key));
    await hold.reached;
    await sleep(3300); // IDEMPOTENCY_LEASE_MS = 3000
    const takeOver = await probe(u, probeId, key);
    expect(takeOver.status).toBe(201);
    hold.release();
    const oldRes = await old;
    expect([201, 409]).toContain(oldRes.status);
    if (oldRes.status === 201) expect(oldRes.body).toEqual(takeOver.body);
    expect(await (await testEm()).count(TestProbeEntity, { idemKey: key })).toBe(1);
    expect(await (await testEm()).count(OutboxEventEntity, {})).toBe(1);
  }, 15000);

  it('CT-21: a slow reader refilling the cache after a write is refused (floor + version CAS)', async () => {
    const k = `event:${uuidv7()}`;
    const loader = async () => ({ v: 1, data: { v: 1 } });
    const hold = t.hooks.pause('afterDbReadBeforeRefill');
    const reading = t.cache.getOrLoad(k, 60000, loader);
    await hold.reached;
    await t.cache.raiseFloor(k, 2);
    hold.release();
    await reading;
    const env = JSON.parse((await testRedis().get(PREFIX + k)) ?? '{}');
    expect(env.floor).toBe(2);
    expect(env.v === undefined || env.v >= 2).toBe(true);
  });

  it('CT-23: retention deletes only events done more than 7 days ago; live rows and their deliveries stay (leases checked)', async () => {
    const u = await insertUser();
    await probe(u);
    await probe(u);
    const relay = t.startRelay('relay-a');
    try {
      await t.drain();
    } finally {
      await relay.stop();
    }
    await probe(u); // never delivered: a live row
    const [old, recent, live] = await outboxEvents();
    const em = await testEm();
    await em.nativeUpdate(OutboxEventEntity, { id: old.id }, { doneAt: new Date(Date.now() - 8 * DAY) });
    await em.nativeUpdate(OutboxEventEntity, { id: recent.id }, { doneAt: new Date(Date.now() - 6 * DAY) });
    expect(await t.outboxOps.runRetention()).toBe(1);
    expect((await outboxEvents()).map((e) => e.id)).toEqual([recent.id, live.id]);
    expect(await deliveries({ outboxId: old.id })).toHaveLength(0);
    expect((await deliveries({ outboxId: live.id })).length).toBeGreaterThan(0);
  });

  it('CT-24: the sweeper on two workers promotes each waiting person once and never ahead of the waitlist (job_lease + event lock)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 2 });
    const em = await testEm();
    const waiting: string[] = [];
    for (let i = 0; i < 3; i++) {
      const w = await insertUser();
      const r = em.create(RegistrationEntity, { id: uuidv7(), eventId: ev.id, userId: w.id, status: 'WAITLISTED', seq: i + 1 });
      waiting.push(r.id);
    }
    await em.nativeUpdate(EventEntity, { id: ev.id }, { waitlistCount: 3, nextSeq: 4 });
    await em.flush();
    const late = await insertUser();
    expect((await signUp(ev.id, late)).body).toMatchObject({ status: 'WAITLISTED', position: 4 });
    const FAST = { tickMs: 50, leaseMs: 1000, renewMs: 200, intervalMs: 200 };
    const a = await t.startScheduler('sweeper-a', FAST);
    const b = await t.startScheduler('sweeper-b', FAST);
    try {
      await waitFor(async () => (await eventRow(ev.id)).confirmedCount === 2, 5000);
      await sleep(600); // more ticks of both workers
    } finally {
      await a.stop();
      await b.stop();
    }
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 2, waitlistCount: 2 });
    const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
    expect(promos.map((p) => p.registrationId).sort()).toEqual([waiting[0], waiting[1]].sort());
    expect(promos.every((p) => p.reason === 'SWEEPER')).toBe(true);
  }, 20000);

  it('CT-25: a capped promotion leaves a free seat; a sign-up in the gap is WAITLISTED, not seated (waitlist_count = 0 rule)', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 2 });
    const w = await insertUser();
    const em = await testEm();
    em.create(RegistrationEntity, { id: uuidv7(), eventId: ev.id, userId: w.id, status: 'WAITLISTED', seq: 1 });
    await em.nativeUpdate(EventEntity, { id: ev.id }, { waitlistCount: 1, nextSeq: 2 });
    await em.flush();
    const newcomer = await insertUser();
    expect((await signUp(ev.id, newcomer)).body).toMatchObject({ status: 'WAITLISTED', position: 2 });
    expect((await regOf(ev.id, w.id))[0].status).toBe('WAITLISTED');
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 0, waitlistCount: 2 });
  });

  it('CT-26: a relay whose lease expired mid-dispatch cannot ack twice (guarded ack, lease renewed per dispatch)', async () => {
    const u = await insertUser();
    const hold = t.hooks.pause('beforeDispatch', { instance: 'relay-a' });
    await probe(u);
    const a = t.startRelay('relay-a');
    let b: ReturnType<TestApp['startRelay']> | undefined;
    try {
      await hold.reached;
      await sleep(2300); // RELAY_LEASE_MS = 2000
      b = t.startRelay('relay-b');
      await waitFor(async () => (await deliveries()).every((d) => d.deliveredAt !== null));
      const deliveredAt = (await deliveries()).map((d) => d.deliveredAt!.getTime());
      hold.release();
      await sleep(300);
      expect((await deliveries()).map((d) => d.deliveredAt!.getTime())).toEqual(deliveredAt);
      const [ev] = await outboxEvents();
      expect(ev.pendingDeliveries).toBe(0);
      expect(ev.doneAt).not.toBeNull();
    } finally {
      hold.release();
      await a.stop();
      await b?.stop();
    }
  }, 15000);

  it('CT-27: the target deleted by another admin between the read and the lock → 409 USER_NOT_ACTIVE, no CONFIRMED DELETED user', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 5 });
    const target = await insertUser();
    const second = await insertUser({ role: 'ADMIN' });
    const hold = t.hooks.pause('afterTargetRead');
    const adding = fire(adminSend('post', `/admin/events/${ev.id}/registrations`, { body: { userId: target.id } }));
    await hold.reached;
    expect((await adminSend('delete', `/admin/users/${target.id}`, { as: second })).status).toBe(202);
    hold.release();
    const res = await adding;
    expect([res.status, res.body.code]).toEqual([409, 'USER_NOT_ACTIVE']);
    expect(await (await testEm()).count(RegistrationEntity, { userId: target.id })).toBe(0);
    expect(await eventRow(ev.id)).toMatchObject({ confirmedCount: 0, version: 1 });
  });

  it('CT-28: a failure after the commit never deletes the key → the retry replays, one effect', async () => {
    const u = await insertUser();
    const probeId = uuidv7();
    const key = ik();
    t.hooks.failOnce('afterCommitBeforeResponse', new Error('response building failed'));
    expect((await probe(u, probeId, key)).status).toBe(500);
    const em = await testEm();
    expect((await em.findOneOrFail(IdempotencyKeyEntity, { userId: u.id, key }, { refresh: true })).status).toBe('COMPLETED');
    const retry = await probe(u, probeId, key);
    expect([retry.status, retry.headers['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await em.count(TestProbeEntity, { idemKey: key })).toBe(1);
  });

  it('CT-29: a lost COMMIT acknowledgement keeps the COMPLETED key (release guarded by IN_PROGRESS) → the retry replays, one effect', async () => {
    const u = await insertUser();
    const probeId = uuidv7();
    const key = ik();
    t.hooks.failOnce('afterCommit', Object.assign(new Error('Connection terminated'), { code: '57P01' }));
    expect((await probe(u, probeId, key)).status).toBeGreaterThanOrEqual(500);
    const em = await testEm();
    expect((await em.findOneOrFail(IdempotencyKeyEntity, { userId: u.id, key }, { refresh: true })).status).toBe('COMPLETED');
    const retry = await probe(u, probeId, key);
    expect([retry.status, retry.headers['idempotent-replayed']]).toEqual([201, 'true']);
    expect(await em.count(TestProbeEntity, { idemKey: key })).toBe(1);
  });

  it('CT-30: bulk-remove mixing CONFIRMED, CANCELLED and other-event rows answers what the single route answers per item', async () => {
    const ev = await insertEvent({ createdBy: admin.id, capacity: 5 });
    const other = await insertEvent({ createdBy: admin.id });
    const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
    const confirmed = await addRegistration(ev.id, a.id, 'CONFIRMED');
    const cancelled = await addRegistration(ev.id, b.id, 'CANCELLED');
    const foreign = await addRegistration(other.id, c.id, 'CONFIRMED');
    const res = await adminSend('post', `/admin/events/${ev.id}/registrations/bulk-remove`, {
      body: { registrationIds: [confirmed.id, cancelled.id, foreign.id] },
    });
    expect(res.status).toBe(200);
    const byId = new Map<string, unknown>(res.body.results.map((r: { id: string }) => [r.id, r]));
    expect(byId.get(confirmed.id)).toEqual({ id: confirmed.id, ok: true });
    expect(byId.get(cancelled.id)).toEqual({ id: cancelled.id, ok: false, code: 'NOT_SIGNED_UP' });
    expect(byId.get(foreign.id)).toEqual({ id: foreign.id, ok: false, code: 'NOT_FOUND' });
    // The single routes answer the same for the same rows.
    const single = await adminSend('delete', `/admin/events/${ev.id}/registrations/${cancelled.id}`);
    expect([single.status, single.body.code]).toEqual([404, 'NOT_SIGNED_UP']);
    const singleForeign = await adminSend('delete', `/admin/events/${ev.id}/registrations/${foreign.id}`);
    expect([singleForeign.status, singleForeign.body.code]).toEqual([404, 'NOT_FOUND']);
  });

  // Last: it disconnects and reconnects the app's Redis client.
  it('CT-22: a Redis outage and reconnect bumps the epoch, so entries written before are misses (no stale read)', async () => {
    const k = `event:${uuidv7()}`;
    await t.cache.getOrLoad(k, 60000, async () => ({ v: 1, data: { v: 1 } }));
    const before = Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0);
    const ended = new Promise<void>((r) => t.redis.once('end', () => r()));
    t.redis.disconnect();
    if (t.redis.status !== 'end') await ended;
    await t.redis.connect();
    await sleep(100);
    expect(Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0)).toBeGreaterThan(before);
    const load = jest.fn(async () => ({ v: 1, data: { v: 1 } }));
    await t.cache.getOrLoad(k, 60000, load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
