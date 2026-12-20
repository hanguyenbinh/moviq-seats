import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './client';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

function setup(response: Response | (() => Response), token: string | null = 'tok') {
  const fetchFn = vi.fn(async () => (typeof response === 'function' ? response() : response));
  const onUnauthenticated = vi.fn();
  const client = createApiClient({ getToken: () => token, onUnauthenticated, fetchFn: fetchFn as unknown as typeof fetch });
  return { client, fetchFn, onUnauthenticated };
}

/** T022: API client error parsing and auth header rules (contracts/api.md §Errors, R§14). */
describe('api client', () => {
  it('happy: returns the parsed JSON body and sends Authorization + Idempotency-Key', async () => {
    const { client, fetchFn } = setup(json(201, { id: 'e1' }));
    await expect(client.request('POST', '/api/events', { body: { a: 1 }, idempotencyKey: 'k1' })).resolves.toEqual({ id: 'e1' });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).toBe('/api/events');
    expect(headers.get('Authorization')).toBe('Bearer tok');
    expect(headers.get('Idempotency-Key')).toBe('k1');
    expect(init.body).toBe(JSON.stringify({ a: 1 }));
  });

  it('negative: parses {code, params, fields, requestId} into ApiError', async () => {
    const body = { code: 'VALIDATION_FAILED', message: 'x', params: { a: 1 }, fields: [{ field: 'name', rule: 'maxLength', params: { max: 5 } }], requestId: 'r1' };
    const { client } = setup(json(400, body));
    const err = await client.request('POST', '/api/events').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', params: { a: 1 }, fields: body.fields, requestId: 'r1' });
  });

  it('edge: an nginx body without requestId (429) keeps code and Retry-After', async () => {
    const { client } = setup(json(429, { code: 'RATE_LIMITED' }, { 'Retry-After': '1' }));
    await expect(client.request('GET', '/api/events')).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED', requestId: undefined, retryAfter: 1 });
  });

  it.each([
    [502, 'UNKNOWN_OUTCOME'],
    [504, 'UNKNOWN_OUTCOME'],
    [500, 'INTERNAL'],
  ])('edge: status %d without a code → %s', async (status, code) => {
    const { client } = setup(new Response('<html>bad gateway</html>', { status }));
    await expect(client.request('GET', '/api/events')).rejects.toMatchObject({ status, code });
  });

  it('edge: a network failure → UNKNOWN_OUTCOME', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const client = createApiClient({ getToken: () => null, onUnauthenticated: vi.fn(), fetchFn: fetchFn as unknown as typeof fetch });
    await expect(client.request('GET', '/api/events')).rejects.toMatchObject({ code: 'UNKNOWN_OUTCOME' });
  });

  it('negative: UNAUTHENTICATED logs out; other 401/403 codes do not', async () => {
    const a = setup(json(401, { code: 'UNAUTHENTICATED', requestId: 'r' }));
    await a.client.request('GET', '/api/me').catch(() => undefined);
    expect(a.onUnauthenticated).toHaveBeenCalledTimes(1);
    const b = setup(json(401, { code: 'INVALID_CREDENTIALS', requestId: 'r' }));
    await b.client.request('POST', '/api/auth/login').catch(() => undefined);
    const c = setup(json(403, { code: 'PASSWORD_CHANGE_REQUIRED', requestId: 'r' }));
    await c.client.request('GET', '/api/events/x/me').catch(() => undefined);
    expect(b.onUnauthenticated).not.toHaveBeenCalled();
    expect(c.onUnauthenticated).not.toHaveBeenCalled();
  });

  it('validation: no Authorization header to /api/auth/*', async () => {
    const { client, fetchFn } = setup(json(200, { token: 't' }));
    await client.request('POST', '/api/auth/login', { body: {} });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });

  it('edge: 204 → resolves undefined', async () => {
    const { client } = setup(new Response(null, { status: 204 }));
    await expect(client.request('POST', '/api/me/logout-all')).resolves.toBeUndefined();
  });
});
