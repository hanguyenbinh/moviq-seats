import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './client';
import { RETRY_POLICY, requestWithRetry } from './retry';

/** T118: safe retries of Idempotency-Key routes (US8, contracts/api.md §Error codes, R§5). */
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function setup(replies: Reply[]) {
  let i = 0;
  const seen: Headers[] = [];
  const fetchFn = vi.fn(async (_u: RequestInfo | URL, init: RequestInit = {}) => {
    seen.push(new Headers(init.headers));
    const r = replies[Math.min(i++, replies.length - 1)];
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json', ...r.headers } });
  });
  const api = createApiClient({ getToken: () => 't', onUnauthenticated: () => undefined, fetchFn: fetchFn as unknown as typeof fetch });
  const delays: number[] = [];
  const sleep = vi.fn(async (ms: number) => void delays.push(ms));
  const run = <T>(opts: Record<string, unknown> = { idempotencyKey: 'k1' }, random = () => 0.5) =>
    requestWithRetry<T>(api, 'POST', '/api/x', opts, { sleep, random });
  return { run, api, fetchFn, seen, delays, sleep };
}
const busy: Reply = { status: 503, body: { code: 'BUSY_RETRY' }, headers: { 'Retry-After': '2' } };
const inProgress: Reply = { status: 409, body: { code: 'IDEMPOTENCY_IN_PROGRESS' } };
const done: Reply = { status: 201, body: { id: 'a' } };
const keys = (s: ReturnType<typeof setup>) => s.seen.map((h) => h.get('Idempotency-Key'));

describe('requestWithRetry', () => {
  it('happy: a success is one call with the key', async () => {
    const s = setup([done]);
    await expect(s.run()).resolves.toEqual({ id: 'a' });
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
    expect(keys(s)).toEqual(['k1']);
    expect(s.sleep).not.toHaveBeenCalled();
  });

  it('happy: BUSY_RETRY then success retries with the same key after Retry-After plus jitter', async () => {
    const s = setup([busy, done]);
    await expect(s.run()).resolves.toEqual({ id: 'a' });
    expect(keys(s)).toEqual(['k1', 'k1']);
    expect(s.delays).toHaveLength(1);
    expect(s.delays[0]).toBeGreaterThanOrEqual(2000);
    expect(s.delays[0]).toBeLessThan(2000 + 1000);
  });

  it('edge: the jitter grows with the random draw but stays bounded', async () => {
    const lo = setup([busy, done]);
    await lo.run({ idempotencyKey: 'k1' }, () => 0);
    const hi = setup([busy, done]);
    await hi.run({ idempotencyKey: 'k1' }, () => 0.999);
    expect(hi.delays[0]).toBeGreaterThan(lo.delays[0]);
    expect(lo.delays[0]).toBe(2000);
  });

  it('edge: BUSY_RETRY without Retry-After still waits (1 s base)', async () => {
    const s = setup([{ status: 503, body: { code: 'BUSY_RETRY' } }, done]);
    await s.run({ idempotencyKey: 'k1' }, () => 0);
    expect(s.delays).toEqual([1000]);
  });

  it('negative: BUSY_RETRY forever → 3 retries (4 calls), then the error is thrown', async () => {
    const s = setup([busy]);
    await expect(s.run()).rejects.toMatchObject({ code: 'BUSY_RETRY' });
    expect(s.fetchFn).toHaveBeenCalledTimes(4);
    expect(new Set(keys(s)).size).toBe(1);
  });

  it.each([
    ['nginx 502', { status: 502 }],
    ['nginx 504', { status: 504 }],
  ])('happy: UNKNOWN_OUTCOME (%s) is retried with the same key', async (_n, bad) => {
    const s = setup([bad, bad, done]);
    await expect(s.run()).resolves.toEqual({ id: 'a' });
    expect(keys(s)).toEqual(['k1', 'k1', 'k1']);
    expect(s.delays).toHaveLength(2);
  });

  it('edge: a network failure is UNKNOWN_OUTCOME and is retried', async () => {
    let n = 0;
    const fetchFn = vi.fn(async () => {
      if (++n === 1) throw new TypeError('network');
      return new Response('{}', { status: 200 });
    });
    const api = createApiClient({ getToken: () => null, onUnauthenticated: () => undefined, fetchFn: fetchFn as unknown as typeof fetch });
    await requestWithRetry(api, 'POST', '/api/x', { idempotencyKey: 'k' }, { sleep: async () => undefined, random: () => 0 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('negative: UNKNOWN_OUTCOME forever → 3 retries (4 calls), then the error is thrown', async () => {
    const s = setup([{ status: 504 }]);
    await expect(s.run()).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
    expect(s.fetchFn).toHaveBeenCalledTimes(4);
  });

  it('edge: BUSY_RETRY and UNKNOWN_OUTCOME share one budget of 3 retries', async () => {
    const s = setup([busy, { status: 504 }, busy, { status: 504 }]);
    await expect(s.run()).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
    expect(s.fetchFn).toHaveBeenCalledTimes(4);
  });

  it('happy: IDEMPOTENCY_IN_PROGRESS is retried every 1 s with the same key', async () => {
    const s = setup([inProgress, inProgress, done]);
    await expect(s.run()).resolves.toEqual({ id: 'a' });
    expect(s.delays).toEqual([1000, 1000]);
    expect(keys(s)).toEqual(['k1', 'k1', 'k1']);
  });

  it('negative: IDEMPOTENCY_IN_PROGRESS for 10 s in total → 10 retries (11 calls), then the error is thrown', async () => {
    const s = setup([inProgress]);
    await expect(s.run()).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS' });
    expect(s.fetchFn).toHaveBeenCalledTimes(11);
    expect(s.delays.reduce((a, b) => a + b, 0)).toBe(10000);
  });

  it.each([
    [400, 'VALIDATION_FAILED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'ALREADY_SIGNED_UP'],
    [412, 'VERSION_CONFLICT'],
    [422, 'IDEMPOTENCY_KEY_MISMATCH'],
    [429, 'RATE_LIMITED'],
  ])('negative: %s %s is never retried', async (status, code) => {
    const s = setup([{ status, body: { code } }, done]);
    await expect(s.run()).rejects.toMatchObject({ status, code });
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('negative: 500 INTERNAL is not retried', async () => {
    const s = setup([{ status: 500, body: { code: 'INTERNAL' } }, done]);
    await expect(s.run()).rejects.toBeInstanceOf(ApiError);
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['register', '/api/auth/register'],
    ['login', '/api/auth/login'],
    ['password change', '/api/me/password'],
  ])('negative: %s has no Idempotency-Key → UNKNOWN_OUTCOME is thrown at once, no retry', async (_n, path) => {
    const s = setup([{ status: 504 }, done]);
    const api = createApiClient({ getToken: () => 't', onUnauthenticated: () => undefined, fetchFn: s.fetchFn as unknown as typeof fetch });
    await expect(requestWithRetry(api, 'POST', path, { body: {} }, { sleep: s.sleep, random: () => 0 })).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
    expect(s.fetchFn).toHaveBeenCalledTimes(1);
    expect(s.sleep).not.toHaveBeenCalled();
  });

  it('edge: the body and the headers (If-Match) of the first call are sent unchanged on every retry', async () => {
    const s = setup([busy, done]);
    await s.run({ idempotencyKey: 'k1', body: { a: 1 }, headers: { 'If-Match': '"3"' } });
    expect(s.seen[1].get('If-Match')).toBe('"3"');
    expect(s.fetchFn.mock.calls.map((c) => (c[1] as RequestInit).body)).toEqual(['{"a":1}', '{"a":1}']);
  });

  it('edge: onHeaders runs only for the answer that succeeded', async () => {
    const s = setup([busy, done]);
    const onHeaders = vi.fn();
    await s.run({ idempotencyKey: 'k1', onHeaders });
    expect(onHeaders).toHaveBeenCalledTimes(1);
  });

  it('edge: the default sleep and jitter work (a real, short wait)', async () => {
    vi.useFakeTimers();
    try {
      const s = setup([{ status: 503, body: { code: 'BUSY_RETRY' }, headers: { 'Retry-After': '0' } }, done]);
      const api = createApiClient({ getToken: () => null, onUnauthenticated: () => undefined, fetchFn: s.fetchFn as unknown as typeof fetch });
      const p = requestWithRetry(api, 'POST', '/api/x', { idempotencyKey: 'k' });
      await vi.advanceTimersByTimeAsync(2000);
      await expect(p).resolves.toEqual({ id: 'a' });
      expect(s.fetchFn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** D10 (docs/review/2026-12-20-decisions-for-review.md): every retry limit lives in one config object. */
describe('RETRY_POLICY', () => {
  it('happy: the defaults are the contract values (3 retries; 1 s steps for 10 s; 1 s default wait; jitter < 1 s)', () => {
    expect(RETRY_POLICY).toEqual({ maxTransientRetries: 3, inProgressStepMs: 1000, inProgressTotalMs: 10_000, defaultRetryAfterS: 1, jitterMaxMs: 1000 });
  });

  it('edge: a caller policy caps the transient retries (1 retry → 2 calls, then the error)', async () => {
    const s = setup([busy, busy, done]);
    const call = requestWithRetry(s.api, 'POST', '/api/x', { idempotencyKey: 'k1' }, { sleep: s.sleep, random: () => 0, policy: { maxTransientRetries: 1 } });
    await expect(call).rejects.toMatchObject({ code: 'BUSY_RETRY' });
    expect(s.fetchFn).toHaveBeenCalledTimes(2);
  });

  it('edge: a caller policy sets the in-progress step and total (500 ms steps for 1 s → 3 calls)', async () => {
    const s = setup([inProgress]);
    const call = requestWithRetry(s.api, 'POST', '/api/x', { idempotencyKey: 'k1' }, { sleep: s.sleep, policy: { inProgressStepMs: 500, inProgressTotalMs: 1000 } });
    await expect(call).rejects.toMatchObject({ code: 'IDEMPOTENCY_IN_PROGRESS' });
    expect(s.fetchFn).toHaveBeenCalledTimes(3);
    expect(s.delays).toEqual([500, 500]);
  });

  it('edge: default wait and jitter come from the policy when there is no Retry-After', async () => {
    const s = setup([{ status: 502 }, done]);
    await requestWithRetry(s.api, 'POST', '/api/x', { idempotencyKey: 'k1' }, { sleep: s.sleep, random: () => 0.5, policy: { defaultRetryAfterS: 2, jitterMaxMs: 200 } });
    expect(s.delays).toEqual([2100]);
  });
});
