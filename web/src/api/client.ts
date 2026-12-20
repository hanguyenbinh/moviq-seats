import type { ErrorCode } from '../contracts-ts/error-code';
import type { ClientCode } from './client-codes';

export interface FieldError {
  field: string;
  rule: string;
  params?: Record<string, unknown>;
}

/** Every failed call rejects with this (contracts/api.md §Errors). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | ClientCode | string,
    readonly params: Record<string, unknown> = {},
    readonly fields: FieldError[] = [],
    readonly requestId?: string,
    readonly retryAfter?: number,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export interface ApiClientOptions {
  getToken: () => string | null;
  /** Called only for UNAUTHENTICATED (the only code that logs out). */
  onUnauthenticated: () => void;
  /** Called for 403 PASSWORD_CHANGE_REQUIRED: the account must change its password first (contracts/api.md). */
  onPasswordChangeRequired?: () => void;
  fetchFn?: typeof fetch;
}

export interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  /** Called with the response headers of a successful answer (e.g. the `ETag` a poll sends back as `If-None-Match`). */
  onHeaders?: (headers: Headers) => void;
}

export interface ApiClient {
  request<T>(method: string, path: string, opts?: RequestOptions): Promise<T>;
  /** GET a file (CSV export) as a Blob; failures reject like `request`. */
  download(path: string): Promise<Blob>;
}

const isAuthRoute = (path: string): boolean => path.startsWith('/api/auth/');

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toError(res: Response, body: unknown): ApiError {
  const b = (body && typeof body === 'object' ? body : {}) as {
    code?: unknown;
    params?: Record<string, unknown>;
    fields?: FieldError[];
    requestId?: unknown;
  };
  const retry = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
  // A body without a code is not ours: nginx 502/504 means the outcome is unknown; anything else is INTERNAL.
  const code =
    typeof b.code === 'string' ? b.code : res.status === 502 || res.status === 504 ? 'UNKNOWN_OUTCOME' : 'INTERNAL';
  return new ApiError(
    res.status,
    code,
    b.params ?? {},
    b.fields ?? [],
    typeof b.requestId === 'string' ? b.requestId : undefined,
    Number.isFinite(retry) ? retry : undefined,
  );
}

/** T039: fetch wrapper; no Authorization header on /api/auth/*. */
export function createApiClient(opts: ApiClientOptions): ApiClient {
  const fetchFn = opts.fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  /** One call: the token, the network failure → UNKNOWN_OUTCOME and the error parsing are the same for JSON and files. */
  async function send(method: string, path: string, headers: Record<string, string>, body?: string): Promise<Response> {
    const token = opts.getToken();
    if (token && !isAuthRoute(path)) headers.Authorization = `Bearer ${token}`;
    try {
      return await fetchFn(path, { method, headers, body });
    } catch {
      throw new ApiError(0, 'UNKNOWN_OUTCOME');
    }
  }

  async function fail(res: Response): Promise<never> {
    const err = toError(res, await readJson(res));
    if (err.code === 'UNAUTHENTICATED') opts.onUnauthenticated();
    else if (err.code === 'PASSWORD_CHANGE_REQUIRED') opts.onPasswordChangeRequired?.();
    throw err;
  }

  return {
    async request<T>(method: string, path: string, ro: RequestOptions = {}): Promise<T> {
      const headers: Record<string, string> = { Accept: 'application/json', ...ro.headers };
      if (ro.idempotencyKey) headers['Idempotency-Key'] = ro.idempotencyKey;
      if (ro.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await send(method, path, headers, ro.body === undefined ? undefined : JSON.stringify(ro.body));
      if (res.ok) {
        ro.onHeaders?.(res.headers);
        return (await readJson(res)) as T;
      }
      return fail(res);
    },
    async download(path: string): Promise<Blob> {
      const res = await send('GET', path, { Accept: 'text/csv' });
      if (res.ok) return res.blob();
      return fail(res);
    },
  };
}
