import { ApiError, type ApiClient, type RequestOptions } from './client';

/**
 * Every retry limit in one place (decision D10, docs/review/2026-12-20-decisions-for-review.md). Defaults are the
 * contract values (contracts/api.md §Error codes); a caller may pass its own limits through `deps.policy`.
 */
export interface RetryPolicy {
  /** `BUSY_RETRY` and `UNKNOWN_OUTCOME`: retries in all (calls = this + 1). */
  maxTransientRetries: number;
  /** `IDEMPOTENCY_IN_PROGRESS`: wait between tries, and the most waited in total. */
  inProgressStepMs: number;
  inProgressTotalMs: number;
  /** Wait after `BUSY_RETRY` / `UNKNOWN_OUTCOME` when the answer has no `Retry-After`. */
  defaultRetryAfterS: number;
  /** Random extra wait (0 to this, exclusive) so many clients do not retry in the same instant. */
  jitterMaxMs: number;
}

export const RETRY_POLICY: Readonly<RetryPolicy> = Object.freeze({
  maxTransientRetries: 3,
  inProgressStepMs: 1000,
  inProgressTotalMs: 10_000,
  defaultRetryAfterS: 1,
  jitterMaxMs: 1000,
});

export interface RetryDeps {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  policy?: Partial<RetryPolicy>;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One call with the automatic retries of US8 (R§5). Only a call that carries an `idempotencyKey` is ever retried, and
 * every retry sends the same key, body and headers, so the server sees one intent. Register, login and password
 * change have no key: their `UNKNOWN_OUTCOME` is thrown at once and the page shows its toast. Any other error (all
 * other 4xx, 500) is thrown at once.
 */
export async function requestWithRetry<T>(
  api: ApiClient,
  method: string,
  path: string,
  opts: RequestOptions = {},
  deps: RetryDeps = {},
): Promise<T> {
  const sleep = deps.sleep ?? realSleep;
  const random = deps.random ?? Math.random;
  const p: RetryPolicy = { ...RETRY_POLICY, ...deps.policy };
  let transient = 0;
  let waited = 0;
  for (;;) {
    try {
      return await api.request<T>(method, path, opts);
    } catch (err) {
      if (!(err instanceof ApiError) || !opts.idempotencyKey) throw err;
      let delay: number;
      if (err.code === 'BUSY_RETRY' || err.code === 'UNKNOWN_OUTCOME') {
        if (transient >= p.maxTransientRetries) throw err;
        transient += 1;
        delay = (err.retryAfter ?? p.defaultRetryAfterS) * 1000 + Math.floor(random() * p.jitterMaxMs);
      } else if (err.code === 'IDEMPOTENCY_IN_PROGRESS') {
        if (waited + p.inProgressStepMs > p.inProgressTotalMs) throw err;
        delay = p.inProgressStepMs;
        waited += delay;
      } else {
        throw err;
      }
      await sleep(delay);
    }
  }
}
