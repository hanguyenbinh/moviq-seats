import { vi } from 'vitest';

export interface FakeReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type FakeRoute = FakeReply | ((body: unknown, headers: Headers) => FakeReply);

/** fetch stand-in for page specs: routes keyed `"<METHOD> <path>"`; an unknown route answers 404 NOT_FOUND. */
export function fakeApi(routes: Record<string, FakeRoute>) {
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${String(input)}`;
    const route = routes[key];
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const reply: FakeReply = !route
      ? { status: 404, body: { code: 'NOT_FOUND' } }
      : typeof route === 'function'
        ? route(body, new Headers(init.headers))
        : route;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    });
  });
  /** Calls as `{key, body, auth}`. */
  const calls = () =>
    fetchFn.mock.calls.map(([input, init = {}]) => ({
      key: `${init.method ?? 'GET'} ${String(input)}`,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      auth: new Headers(init.headers).get('Authorization'),
    }));
  /** Request headers of call `i`. */
  const headersOf = (i: number) => new Headers(fetchFn.mock.calls[i]?.[1]?.headers);
  return { fetchFn: fetchFn as unknown as typeof fetch, calls, headersOf };
}
