import { v7 as uuidv7 } from 'uuid';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../../src/events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { checkInvariants } from '../../src/load/check-invariants';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertEvent, insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** T077: DELETE /events/:id/registrations/me and the promotion sweeper (US5; R§5, R§6, R§7, R§9, R§18). */
describe('cancel and promotion (US5)', () => {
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

  const signUp = (eventId: string, userId: string) =>
    t.http().post(`/api/events/${eventId}/registrations`).set('x-test-user', userId).set('Idempotency-Key', ik());
  const cancel = (eventId: string, userId: string, key: string | null = ik()) => {
    const r = t.http().delete(`/api/events/${eventId}/registrations/me`).set('x-test-user', userId);
    return key === null ? r : r.set('Idempotency-Key', key);
  };

  it('happy (US5.1): confirmed cancels → 200 {cancelled, promotedName, version}; #1 confirmed; promotion row; outbox; floor raised', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 1 });
    const a = await insertUser({ name: 'Ann' });
    const b = await insertUser({ name: 'Binh' });
    const c = await insertUser({ name: 'Cuong' });
    for (const u of [a, b, c]) await signUp(ev.id, u.id);
    const key = ik();
    const res = await cancel(ev.id, a.id, key);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cancelled: true, promotedName: 'Binh', version: 5 });
    const em = await testEm();
    const rows = await em.find(RegistrationEntity, { eventId: ev.id }, { orderBy: { seq: 'asc' } });
    expect(rows.map((r) => [r.userId, r.status, r.cancelledBy])).toEqual([
      [a.id, 'CANCELLED', 'SELF'],
      [b.id, 'CONFIRMED', null],
      [c.id, 'WAITLISTED', null],
    ]);
    expect(await em.findOneOrFail(EventEntity, ev.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 1, version: 5 });
    expect(await em.find(PromotionEntity, { eventId: ev.id })).toEqual([
      expect.objectContaining({ registrationId: rows[1].id, freedByRegistrationId: rows[0].id, reason: 'CANCEL' }),
    ]);
    const out = await em.find(OutboxEventEntity, { type: { $in: ['RegistrationCancelled', 'RegistrationPromoted'] } }, { orderBy: { id: 'asc' } });
    expect(out.map((o) => [o.type, o.aggregateId, o.payload.meta.aggregateVersion])).toEqual([
      ['RegistrationCancelled', rows[0].id, 5],
      ['RegistrationPromoted', rows[1].id, 5],
    ]);
    // R§5: the key stores ids only — never the promoted user's name.
    const stored = await em.findOneOrFail(IdempotencyKeyEntity, { userId: a.id, key });
    expect(JSON.stringify(stored.responseBody)).not.toContain('Binh');
    expect(JSON.parse((await testRedis().get(`seats:v1:event:${ev.id}`)) ?? '{}').floor).toBe(5);
    // Positions shift: Cuong is now #1.
    expect((await t.http().get(`/api/events/${ev.id}/me`).set('x-test-user', c.id)).body).toEqual({ status: 'WAITLISTED', position: 1 });
  });

  it('happy (US5.2): waitlisted cancels → promotedName null; nobody promoted; the one behind moves up', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 1 });
    const [a, b, c] = [await insertUser(), await insertUser(), await insertUser()];
    for (const u of [a, b, c]) await signUp(ev.id, u.id);
    const res = await cancel(ev.id, b.id);
    expect(res.body).toEqual({ cancelled: true, promotedName: null, version: 5 });
    const em = await testEm();
    expect(await em.count(PromotionEntity, {})).toBe(0);
    expect((await t.http().get(`/api/events/${ev.id}/me`).set('x-test-user', c.id)).body).toEqual({ status: 'WAITLISTED', position: 1 });
  });

  it('happy (US5.3): a replay with the same key → same body, Idempotent-Replayed; then a new sign-up is a new row', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 3 });
    const a = await insertUser();
    await signUp(ev.id, a.id);
    const key = ik();
    const first = await cancel(ev.id, a.id, key);
    const again = await cancel(ev.id, a.id, key);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect((await signUp(ev.id, a.id)).status).toBe(201);
    expect(await (await testEm()).count(RegistrationEntity, { eventId: ev.id, userId: a.id })).toBe(2);
  });

  it('negative: no spot → 404 NOT_SIGNED_UP; unknown event → 404 NOT_FOUND; started → 409 EVENT_STARTED; no key → 400', async () => {
    const ev = await insertEvent({ createdBy: org });
    const u = await insertUser();
    expect((await cancel(ev.id, u.id)).body.code).toBe('NOT_SIGNED_UP');
    expect((await cancel(uuidv7(), u.id)).body.code).toBe('NOT_FOUND');
    expect((await cancel(ev.id, u.id, null)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const past = await insertEvent({ createdBy: org, startsAt: new Date(Date.now() - 3600 * 1000) });
    const em = await testEm();
    em.create(RegistrationEntity, { id: uuidv7(), eventId: past.id, userId: u.id, status: 'CONFIRMED', seq: 1, confirmedAt: new Date() });
    await em.flush();
    const res = await cancel(past.id, u.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EVENT_STARTED');
  });

  it('edge: a free seat with a waitlist (factory) → a sign-up meanwhile is WAITLISTED (CT-25); the sweeper promotes within 2 s', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 2 });
    const w = await insertUser();
    const em = await testEm();
    em.create(RegistrationEntity, { id: uuidv7(), eventId: ev.id, userId: w.id, status: 'WAITLISTED', seq: 1 });
    await em.nativeUpdate(EventEntity, { id: ev.id }, { waitlistCount: 1, nextSeq: 2 });
    await em.flush();
    const late = await insertUser();
    expect((await signUp(ev.id, late.id)).body).toMatchObject({ status: 'WAITLISTED', position: 2 });

    const sched = await t.startScheduler('sweeper', { tickMs: 50, intervalMs: 200 });
    try {
      const deadline = Date.now() + 2000;
      let e = await (await testEm()).findOneOrFail(EventEntity, ev.id);
      while (e.waitlistCount > 0 && Date.now() < deadline) {
        await sleep(50);
        e = await (await testEm()).findOneOrFail(EventEntity, ev.id);
      }
      expect(e).toMatchObject({ confirmedCount: 2, waitlistCount: 0 });
    } finally {
      await sched.stop();
    }
    const promos = await (await testEm()).find(PromotionEntity, { eventId: ev.id });
    expect(promos.map((p) => [p.reason, p.freedByRegistrationId])).toEqual([
      ['SWEEPER', null],
      ['SWEEPER', null],
    ]);
  });

  it('edge: parallel cancels and sign-ups → every invariant of R§18 holds (checkInvariants = 0 violations)', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 5 });
    const first = await Promise.all(Array.from({ length: 10 }, () => insertUser()));
    for (const u of first) await signUp(ev.id, u.id);
    const fresh = await Promise.all(Array.from({ length: 8 }, () => insertUser()));
    const res = await Promise.all([
      ...first.slice(0, 5).map((u) => cancel(ev.id, u.id)),
      ...first.slice(7, 9).map((u) => cancel(ev.id, u.id)),
      ...fresh.map((u) => signUp(ev.id, u.id)),
    ]);
    expect(res.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const em = await testEm();
    expect(await em.findOneOrFail(EventEntity, ev.id)).toMatchObject({ confirmedCount: 5, waitlistCount: 6 });
    expect(await checkInvariants(em)).toEqual([]);
  }, 30000);

  it('validation: checkInvariants reports a broken counter and a free seat beside a waitlist', async () => {
    const ev = await insertEvent({ createdBy: org, capacity: 2 });
    const u = await insertUser();
    const em = await testEm();
    em.create(RegistrationEntity, { id: uuidv7(), eventId: ev.id, userId: u.id, status: 'WAITLISTED', seq: 1 });
    await em.nativeUpdate(EventEntity, { id: ev.id }, { waitlistCount: 2, nextSeq: 2 });
    await em.flush();
    const found = await checkInvariants(await testEm());
    expect(found.some((v) => v.startsWith('counters') && v.includes(ev.id))).toBe(true);
    expect(found.some((v) => v.startsWith('waitlist-with-free-seat') && v.includes(ev.id))).toBe(true);
  });
});
