import { v7 as uuidv7 } from 'uuid';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertEvent, insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';

const HOUR = 3600 * 1000;

/** T069: POST /events/:id/registrations (US4; R§3 8b, R§5, R§6, R§7, R§9). */
describe('sign up (US4)', () => {
  let t: TestApp;
  let org: string;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    t.hooks.reset();
    await resetDb();
    await flush();
    org = (await insertUser()).id;
  });

  const signUp = (eventId: string, userId: string, key: string | null = ik()) => {
    const r = t.http().post(`/api/events/${eventId}/registrations`).set('x-test-user', userId);
    return key === null ? r : r.set('Idempotency-Key', key);
  };
  const newUser = async () => (await insertUser()).id;

  it('happy: 201 CONFIRMED with the new version; row, counters, next_seq; RegistrationConfirmed; event floor raised', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 2 });
    const u = await newUser();
    const res = await signUp(ev.id, u);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ status: 'CONFIRMED', version: 2 });
    const em = await testEm();
    const rows = await em.find(RegistrationEntity, { eventId: ev.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: u, status: 'CONFIRMED', seq: 1 });
    expect(rows[0].confirmedAt).toBeInstanceOf(Date);
    expect(await em.findOneOrFail(EventEntity, ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 0, nextSeq: 2, version: 2 });
    const out = await em.find(OutboxEventEntity, { aggregateId: rows[0].id });
    expect(out.map((o) => [o.type, o.aggregateType, o.payload.data, o.payload.meta.aggregateVersion])).toEqual([
      ['RegistrationConfirmed', 'registration', { eventId: ev.id, userId: u }, 2],
    ]);
    const env = JSON.parse((await testRedis().get(`seats:v1:event:${ev.id}`)) ?? '{}');
    expect(env.floor).toBe(2);
  });

  it('happy: capacity 2, three sign-ups → 2 confirmed, the third WAITLISTED at position 1 (RegistrationWaitlisted)', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 2 });
    const bodies = [];
    for (let i = 0; i < 3; i++) bodies.push((await signUp(ev.id, await newUser())).body);
    expect(bodies).toEqual([
      { status: 'CONFIRMED', version: 2 },
      { status: 'CONFIRMED', version: 3 },
      { status: 'WAITLISTED', position: 1, version: 4 },
    ]);
    const em = await testEm();
    expect(await em.findOneOrFail(EventEntity, ev.id)).toMatchObject({ confirmedCount: 2, waitlistCount: 1 });
    expect((await em.find(OutboxEventEntity, { type: 'RegistrationWaitlisted' })).length).toBe(1);
  });

  it('edge: a second sign-up with a new key → 200 alreadySignedUp with the current status; still one row', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 1 });
    await signUp(ev.id, await newUser());
    const u = await newUser();
    await signUp(ev.id, u);
    const again = await signUp(ev.id, u);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ status: 'WAITLISTED', position: 1, version: 3, alreadySignedUp: true });
    expect(await (await testEm()).count(RegistrationEntity, { eventId: ev.id, userId: u })).toBe(1);
  });

  it('happy: a replay with the same key → same status and body, Idempotent-Replayed, one row', async () => {
    const ev = await insertEvent({ createdBy: org });
    const u = await newUser();
    const key = ik();
    const first = await signUp(ev.id, u, key);
    const again = await signUp(ev.id, u, key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await (await testEm()).count(RegistrationEntity, { eventId: ev.id })).toBe(1);
  });

  it('edge: re-sign-up after own cancel → a new row with a new seq (FR-013)', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 3 });
    const u = await newUser();
    const em = await testEm();
    em.create(RegistrationEntity, { id: uuidv7(), eventId: ev.id, userId: u, status: 'CANCELLED', seq: 1, cancelledAt: new Date(), cancelledBy: 'SELF' });
    await em.nativeUpdate(EventEntity, { id: ev.id }, { nextSeq: 2 });
    await em.flush();
    const res = await signUp(ev.id, u);
    expect(res.status).toBe(201);
    const rows = await (await testEm()).find(RegistrationEntity, { eventId: ev.id, userId: u }, { orderBy: { seq: 'asc' } });
    expect(rows.map((r) => [r.status, r.seq])).toEqual([['CANCELLED', 1], ['CONFIRMED', 2]]);
  });

  it.each([
    ['EVENT_STARTED', { startsAt: new Date(Date.now() - HOUR) }],
    ['EVENT_CANCELLED', { status: 'CANCELLED' as const }],
  ])('negative: 409 %s is stored with the key and replayed; no row, version unchanged', async (code, o) => {
    const ev = await insertEvent({ createdBy: org, ...o });
    const u = await newUser();
    const key = ik();
    const first = await signUp(ev.id, u, key);
    expect(first.status).toBe(409);
    expect(first.body.code).toBe(code);
    const again = await signUp(ev.id, u, key);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe(code);
    expect(again.headers['idempotent-replayed']).toBe('true');
    const em = await testEm();
    expect(await em.count(RegistrationEntity, {})).toBe(0);
    expect((await em.findOneOrFail(EventEntity, ev.id)).version).toBe(1);
  });

  it('negative: an unknown event → 404 NOT_FOUND; a malformed id → 400 VALIDATION_FAILED', async () => {
    const u = await newUser();
    expect((await signUp(uuidv7(), u)).body.code).toBe('NOT_FOUND');
    expect((await signUp('nope', u)).status).toBe(400);
  });

  it('validation: no Idempotency-Key → 400 IDEMPOTENCY_KEY_REQUIRED; not signed in → 401', async () => {
    const ev = await insertEvent({ createdBy: org });
    expect((await signUp(ev.id, await newUser(), null)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const anon = await t.http().post(`/api/events/${ev.id}/registrations`).set('Idempotency-Key', ik());
    expect(anon.status).toBe(401);
    expect(await (await testEm()).count(RegistrationEntity, {})).toBe(0);
  });

  it('edge: 20 parallel sign-ups for 5 seats → 5 CONFIRMED, 15 WAITLISTED with positions 1–15; counters match (CT-1)', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 5 });
    const users = await Promise.all(Array.from({ length: 20 }, () => newUser()));
    const res = await Promise.all(users.map((u) => signUp(ev.id, u)));
    expect(res.map((r) => r.status)).toEqual(Array(20).fill(201));
    const confirmed = res.filter((r) => r.body.status === 'CONFIRMED');
    const waiting = res.filter((r) => r.body.status === 'WAITLISTED');
    expect(confirmed).toHaveLength(5);
    expect(waiting.map((r) => r.body.position).sort((a, b) => a - b)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    const em = await testEm();
    expect(await em.findOneOrFail(EventEntity, ev.id)).toMatchObject({ confirmedCount: 5, waitlistCount: 15, nextSeq: 21, version: 21 });
    const seqs = (await em.find(RegistrationEntity, { eventId: ev.id })).map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  }, 30000);

  describe('admission (R§3 8b)', () => {
    let small: TestApp;
    beforeAll(async () => {
      small = await createTestApp({ relay: false, scheduler: false, config: { admissionHolders: 1, admissionWaitMs: 150 } });
    });
    afterAll(async () => small?.close());

    it('negative: a wait for the event gate over the limit → 503 BUSY_RETRY; no claim row for that key; the holder still succeeds', async () => {
      const ev = await insertEvent({ createdBy: org });
      const [a, b] = [await newUser(), await newUser()];
      const hold = small.hooks.pause('beforeCommit');
      const first = small.http().post(`/api/events/${ev.id}/registrations`).set('x-test-user', a).set('Idempotency-Key', ik()).then((r) => r);
      await hold.reached;
      const keyB = ik();
      const second = await small.http().post(`/api/events/${ev.id}/registrations`).set('x-test-user', b).set('Idempotency-Key', keyB);
      expect(second.status).toBe(503);
      expect(second.body.code).toBe('BUSY_RETRY');
      expect(await (await testEm()).count(IdempotencyKeyEntity, { userId: b })).toBe(0);
      hold.release();
      expect((await first).status).toBe(201);
    });
  });
});
