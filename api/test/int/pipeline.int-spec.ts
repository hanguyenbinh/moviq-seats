import { v7 as uuidv7 } from 'uuid';
import { IdempotencyKeyEntity } from '../../src/shared/infrastructure/persistence/idempotency-key.entity';
import { parseIfMatch } from '../../src/shared/web/if-match';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { freshWindow } from '../support/rate-window';
import { flush } from '../support/redis';

/** T015: request pipeline order of R§3 with the `default` rate-limit profile and real JWTs. */
describe('request pipeline (R§3)', () => {
  let t: TestApp;
  let ipSeq = 0;
  const freshIp = () => `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', rateLimitProfile: 'default', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  const bearer = async (o: { mustChangePassword?: boolean } = {}) => {
    const u = await insertUser(o);
    return { user: u, auth: `Bearer ${signToken({ id: u.id, role: u.role, tokenVersion: u.tokenVersion })}` };
  };

  it('happy: an authenticated probe call passes every step and answers 201', async () => {
    const { auth } = await bearer();
    const res = await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', auth).set('Idempotency-Key', ik());
    expect(res.status).toBe(201);
  });

  it('negative: per-IP limit runs before auth (anonymous over 300/min → 429, even with a bad token)', async () => {
    await freshWindow();
    const ip = freshIp();
    for (let i = 0; i < 300; i++) {
      const ok = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', ip);
      expect(ok.status).toBe(200);
    }
    const over = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', ip).set('Authorization', 'Bearer bad');
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
  }, 60000);

  it('negative: per-user limit after auth (31st seats call within a minute → 429, from different IPs)', async () => {
    await freshWindow();
    const { auth } = await bearer();
    for (let i = 0; i < 30; i++) {
      const ok = await t
        .http()
        .post(`/api/test/probe/${uuidv7()}`)
        .set('X-Forwarded-For', freshIp())
        .set('Authorization', auth)
        .set('Idempotency-Key', ik());
      expect(ok.status).toBe(201);
    }
    const over = await t
      .http()
      .post(`/api/test/probe/${uuidv7()}`)
      .set('X-Forwarded-For', freshIp())
      .set('Authorization', auth)
      .set('Idempotency-Key', ik());
    expect(over.status).toBe(429);
    expect(over.headers['ratelimit-limit']).toBeDefined();
    expect(over.headers['ratelimit-remaining']).toBe('0');
  }, 60000);

  it('negative: PASSWORD_CHANGE_REQUIRED on authenticated routes only', async () => {
    const { auth } = await bearer({ mustChangePassword: true });
    const gated = await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', auth).set('Idempotency-Key', ik());
    expect(gated.status).toBe(403);
    expect(gated.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const open = await t.http().get('/api/test/probe/public').set('Authorization', auth);
    expect(open.status).toBe(200);
  });

  it('validation: a 400 validation error creates no idempotency_key row', async () => {
    const { auth } = await bearer();
    const bad = await t
      .http()
      .post(`/api/test/probe/${uuidv7()}`)
      .set('Authorization', auth)
      .set('Idempotency-Key', ik())
      .send({ value: 5 });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    const badId = await t.http().post('/api/test/probe/not-a-uuid').set('Authorization', auth).set('Idempotency-Key', ik());
    expect(badId.status).toBe(400);
    expect(await (await testEm()).count(IdempotencyKeyEntity, {})).toBe(0);
  });

  it('edge: X-Forwarded-For "a, b" → limiter key is the last hop b (trust proxy 1)', async () => {
    await freshWindow();
    const last = freshIp();
    for (let i = 0; i < 300; i++) {
      await t.http().get('/api/test/probe/public').set('X-Forwarded-For', `${freshIp()}, ${last}`);
    }
    const spoofedFirst = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', `1.1.1.1, ${last}`);
    expect(spoofedFirst.status).toBe(429);
    const otherLast = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', `${last}, ${freshIp()}`);
    expect(otherLast.status).toBe(200);
  }, 60000);

  it('happy: Cache-Control: no-store on the probe write route', async () => {
    const { auth } = await bearer();
    const res = await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', auth).set('Idempotency-Key', ik());
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('edge: request id is server-generated (client X-Request-Id ignored)', async () => {
    const res = await t.http().get('/api/test/probe/public').set('X-Request-Id', 'client-id');
    expect(res.headers['x-request-id']).not.toBe('client-id');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('negative: a bad token on a public route → 401 UNAUTHENTICATED; no token → 200', async () => {
    const bad = await t.http().get('/api/test/probe/public').set('Authorization', 'Bearer not.a.jwt');
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe('UNAUTHENTICATED');
    expect((await t.http().get('/api/test/probe/public')).status).toBe(200);
  });

  it('edge: an expired token on POST /api/auth/* is ignored (200)', async () => {
    const u = await insertUser();
    const expired = signToken({ id: u.id, role: u.role, tokenVersion: u.tokenVersion }, -60);
    const res = await t.http().post('/api/auth/probe-echo').set('Authorization', `Bearer ${expired}`);
    expect(res.status).toBe(200);
  });

  it('negative: an old tv (revoked token) → 401 UNAUTHENTICATED', async () => {
    const u = await insertUser({ tokenVersion: 2 });
    const old = signToken({ id: u.id, role: u.role, tokenVersion: 1 });
    const res = await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', `Bearer ${old}`).set('Idempotency-Key', ik());
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('validation: client key "bulk:x" → 400 VALIDATION_FAILED', async () => {
    const { auth } = await bearer();
    const res = await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', auth).set('Idempotency-Key', 'bulk:x');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('edge: If-Match parser accepts "3" and W/"3"; absent → undefined; garbage → VALIDATION_FAILED', () => {
    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('W/"3"')).toBe(3);
    expect(parseIfMatch(undefined)).toBeUndefined();
    expect(() => parseIfMatch('three')).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
});
