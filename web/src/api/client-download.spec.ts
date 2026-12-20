import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from './client';

function setup(response: Response | (() => Response | Promise<Response>), token: string | null = 'tok') {
  const fetchFn = vi.fn(async () => (typeof response === 'function' ? response() : response));
  const onUnauthenticated = vi.fn();
  const client = createApiClient({ getToken: () => token, onUnauthenticated, fetchFn: fetchFn as unknown as typeof fetch });
  return { client, fetchFn, onUnauthenticated };
}
const readText = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsText(b);
  });
const csv = () => new Response('\uFEFFid\r\n1\r\n#END,1', { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
const jsonErr = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** T094: `download` fetches a CSV through the same client as every call (R§13: fetch + blob, token header). */
describe('api client download', () => {
  it('happy: GETs the path with the bearer token and returns the body as a Blob', async () => {
    const { client, fetchFn } = setup(csv());
    const blob = await client.download('/api/admin/users/export.csv?lang=vi');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/admin/users/export.csv?lang=vi');
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok');
    expect(blob).toBeInstanceOf(Blob);
    expect(await readText(blob)).toContain('#END,1');
  });

  it('edge: no token → no Authorization header', async () => {
    const { client, fetchFn } = setup(csv(), null);
    await client.download('/api/admin/users/export.csv');
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });

  it('negative: 413 EXPORT_TOO_LARGE rejects with the parsed ApiError', async () => {
    const { client } = setup(jsonErr(413, { code: 'EXPORT_TOO_LARGE', requestId: 'r1' }));
    const err = await client.download('/api/admin/users/export.csv').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 413, code: 'EXPORT_TOO_LARGE', requestId: 'r1' });
  });

  it('negative: 429 keeps Retry-After', async () => {
    const { client } = setup(jsonErr(429, { code: 'RATE_LIMITED' }, { 'Retry-After': '3' }));
    await expect(client.download('/api/admin/users/export.csv')).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfter: 3 });
  });

  it('negative: UNAUTHENTICATED calls onUnauthenticated', async () => {
    const { client, onUnauthenticated } = setup(jsonErr(401, { code: 'UNAUTHENTICATED' }));
    await expect(client.download('/api/admin/users/export.csv')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it('edge: a network failure and an nginx 504 are UNKNOWN_OUTCOME', async () => {
    const down = setup(() => Promise.reject(new TypeError('network')));
    await expect(down.client.download('/api/x')).rejects.toMatchObject({ status: 0, code: 'UNKNOWN_OUTCOME' });
    const gw = setup(new Response('<html>', { status: 504 }));
    await expect(gw.client.download('/api/x')).rejects.toMatchObject({ status: 504, code: 'UNKNOWN_OUTCOME' });
  });
});
