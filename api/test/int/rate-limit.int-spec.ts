import { v7 as uuidv7 } from 'uuid';
import { ExportSlot } from '../../src/shared/web/rate-limit/export-slot';
import { limitsFor } from '../../src/shared/web/rate-limit/profiles';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb } from '../support/db';
import { insertUser } from '../support/factories';
import { flush, pause } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const DEFAULT = {
  ipAny: { limit: 300, windowSec: 60 },
  register: { limit: 5, windowSec: 600 },
  login: { limit: 10, windowSec: 60 },
  createEvent: { limit: 10, windowSec: 60 },
  seats: { limit: 30, windowSec: 60 },
  adminWrite: { limit: 60, windowSec: 60 },
};
const times = (n: number) =>
  Object.fromEntries(Object.entries(DEFAULT).map(([k, v]) => [k, { ...v, limit: v.limit * n }]));

/** T020: app rate limits (R§11). */
describe('rate limits (R§11)', () => {
  it('happy: profile table — default, test/e2e ×100, load ×50, limits = default', () => {
    expect(limitsFor('default')).toEqual(DEFAULT);
    expect(limitsFor('test')).toEqual(times(100));
    expect(limitsFor('e2e')).toEqual(times(100));
    expect(limitsFor('load')).toEqual(times(50));
    expect(limitsFor('limits')).toEqual(DEFAULT);
  });

  describe.each(['default', 'test'] as const)('profile %s', (profile) => {
    let t: TestApp;
    let user: string;
    const limits = profile === 'default' ? DEFAULT : times(100);

    beforeAll(async () => {
      t = await createTestApp({ rateLimitProfile: profile, relay: false, scheduler: false });
    });
    afterAll(async () => t?.close());
    beforeEach(async () => {
      await resetDb();
      await flush();
      user = (await insertUser()).id;
    });

    it('happy: RateLimit-* headers carry the per-IP and per-user limits of the profile', async () => {
      const pub = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', '10.20.0.1');
      expect(pub.status).toBe(200);
      expect(pub.headers['ratelimit-limit']).toBe(String(limits.ipAny.limit));
      const write = await t
        .http()
        .post(`/api/test/probe/${uuidv7()}`)
        .set('x-test-user', user)
        .set('Idempotency-Key', ik());
      expect(write.status).toBe(201);
      expect(write.headers['ratelimit-limit']).toBe(String(limits.seats.limit));
      expect(Number(write.headers['ratelimit-remaining'])).toBe(limits.seats.limit - 1);
    });
  });

  describe('behaviour (profile default)', () => {
    let t: TestApp;
    let user: string;
    beforeAll(async () => {
      t = await createTestApp({ rateLimitProfile: 'default', relay: false, scheduler: false });
    });
    afterAll(async () => t?.close());
    beforeEach(async () => {
      await resetDb();
      await flush();
      user = (await insertUser()).id;
    });

    it('negative: over the limit → 429 RATE_LIMITED + Retry-After + RateLimit-Reset', async () => {
      for (let i = 0; i < 60; i++) {
        await t.http().post('/api/test/probe/bulk').set('x-test-user', user).set('Idempotency-Key', ik()).send({ ids: [uuidv7()] });
      }
      const over = await t.http().post('/api/test/probe/bulk').set('x-test-user', user).set('Idempotency-Key', ik()).send({ ids: [uuidv7()] });
      expect(over.status).toBe(429);
      expect(over.body.code).toBe('RATE_LIMITED');
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(over.headers['ratelimit-reset'])).toBeGreaterThan(0);
    }, 60000);

    it('edge: Redis down → the limiter fails open', async () => {
      await pause(1500);
      const res = await t.http().get('/api/test/probe/public').set('X-Forwarded-For', '10.20.0.9');
      expect(res.status).toBe(200);
      await sleep(1600);
    }, 10000);

    it('edge: CSV export concurrency — 1 per instance, the second gets RATE_LIMITED with Retry-After 30', () => {
      const slot = t.app.get(ExportSlot);
      const release = slot.acquire();
      expect(() => slot.acquire()).toThrow(expect.objectContaining({ code: 'RATE_LIMITED', params: { retryAfter: 30 } }));
      release();
      const again = slot.acquire();
      again();
    });
  });
});
