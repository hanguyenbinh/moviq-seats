import type { Response } from 'express';
import { HealthController } from './health.controller';

const res = () => {
  const r = { code: 0, status(c: number) { r.code = c; return r; } };
  return r;
};

/** Coverage review 2026-12-19: GET /api/health (T037). */
describe('HealthController', () => {
  it('happy: both stores answer → 200 ok', async () => {
    const r = res();
    expect(await new HealthController({ ok: async () => true }).health(r as unknown as Response)).toEqual({ status: 'ok' });
    expect(r.code).toBe(200);
  });

  it('negative: a store down → 503 down', async () => {
    const r = res();
    expect(await new HealthController({ ok: async () => false }).health(r as unknown as Response)).toEqual({ status: 'down' });
    expect(r.code).toBe(503);
  });

  it('edge: the probe throws → 503 down, never 500', async () => {
    const r = res();
    const probe = { ok: async () => { throw new Error('db gone'); } };
    expect(await new HealthController(probe).health(r as unknown as Response)).toEqual({ status: 'down' });
    expect(r.code).toBe(503);
  });
});
