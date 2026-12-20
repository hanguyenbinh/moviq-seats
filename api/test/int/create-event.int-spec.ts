import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';
import { freshWindow } from '../support/rate-window';

const inDays = (d: number) => new Date(Date.now() + d * 24 * 3600 * 1000).toISOString();
const body = (o: object = {}) => ({ title: 'Meetup', startsAt: inDays(7), capacity: 50, ...o });

/** T054: POST /events (US2, FR-005, FR-006; R§3, R§5, R§11). */
describe('create event (US2)', () => {
  let t: TestApp;
  let user: string;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
    user = (await insertUser()).id;
  });

  const create = (b: object, key: string | null = ik()) => {
    const r = t.http().post('/api/events').set('x-test-user', user).send(b);
    return key === null ? r : r.set('Idempotency-Key', key);
  };

  it('happy: 201 with the event and version 1; row owned by the caller; EventCreated in the outbox; events:gen raised', async () => {
    const b = body();
    const res = await create(b);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      title: 'Meetup',
      startsAt: new Date(b.startsAt).toISOString(),
      capacity: 50,
      status: 'SCHEDULED',
      version: 1,
    });
    const em = await testEm();
    expect(await em.findOneOrFail(EventEntity, res.body.id)).toMatchObject({ createdBy: user, confirmedCount: 0, waitlistCount: 0 });
    const out = await em.find(OutboxEventEntity, { aggregateId: res.body.id });
    expect(out.map((o) => o.type)).toEqual(['EventCreated']);
    expect(Number(await testRedis().get('seats:v1:events:gen'))).toBeGreaterThanOrEqual(1);
  });

  it('happy: a replay with the same key → same status and body, Idempotent-Replayed, one row', async () => {
    const key = ik();
    const b = body();
    const first = await create(b, key);
    const again = await create(b, key);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await (await testEm()).count(EventEntity, {})).toBe(1);
  });

  it('negative: the same key with another body → 422 IDEMPOTENCY_KEY_MISMATCH', async () => {
    const key = ik();
    await create(body(), key);
    const res = await create(body({ title: 'Other' }), key);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
  });

  it('validation: no Idempotency-Key → 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    const res = await create(body(), null);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('negative: anonymous → 401 UNAUTHENTICATED', async () => {
    const res = await t.http().post('/api/events').set('Idempotency-Key', ik()).send(body());
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('validation: capacity 0 → 400 VALIDATION_FAILED; past start → 400 START_IN_PAST; nothing stored, no claim', async () => {
    const zero = await create(body({ capacity: 0 }));
    expect(zero.status).toBe(400);
    expect(zero.body.code).toBe('VALIDATION_FAILED');
    expect(zero.body.fields).toEqual([{ field: 'capacity', rule: 'min', params: { min: 1 } }]);
    const past = await create(body({ startsAt: inDays(-1) }));
    expect(past.status).toBe(400);
    expect(past.body.code).toBe('START_IN_PAST');
    const em = await testEm();
    expect(await em.count(EventEntity, {})).toBe(0);
    expect(await em.count(IdempotencyKeyEntity, {})).toBe(0);
  });

  it('validation: a missing field or an unknown field → 400 VALIDATION_FAILED', async () => {
    const missing = await create({ title: 'x', startsAt: inDays(3) });
    expect(missing.status).toBe(400);
    expect(missing.body.fields).toEqual([{ field: 'capacity', rule: 'required', params: {} }]);
    const extra = await create(body({ createdBy: 'someone' }));
    expect(extra.status).toBe(400);
    expect(extra.body.fields).toEqual([{ field: 'createdBy', rule: 'unknownField', params: {} }]);
  });

  it.each(['patch', 'delete'] as const)('negative: %s /events/:id → 404 (organizers cannot edit or delete, FR-006)', async (m) => {
    const created = await create(body());
    const res = await t.http()[m](`/api/events/${created.body.id}`).set('x-test-user', user).set('Idempotency-Key', ik()).send({ title: 'x' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

describe('create event rate limit (profile default)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false, rateLimitProfile: 'default' });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  it('edge: the 11th create of a user in one minute → 429 RATE_LIMITED + Retry-After; another user is not limited', async () => {
    await freshWindow(60_000, 10_000);
    const a = (await insertUser()).id;
    const b = (await insertUser()).id;
    const post = (u: string) => t.http().post('/api/events').set('x-test-user', u).set('Idempotency-Key', ik()).send(body());
    for (let i = 0; i < 10; i++) expect((await post(a)).status).toBe(201);
    const limited = await post(a);
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((await post(b)).status).toBe(201);
  });
});
