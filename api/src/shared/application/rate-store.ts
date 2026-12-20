/** Fixed-window counter store (R§11). Implemented over Redis in infrastructure; fails open. */
export interface RateHit {
  count: number;
  resetMs: number;
}

export interface RateStore {
  /** Counts one hit in the window of `key`; null when the store is unreachable (fail open). */
  hit(key: string, windowMs: number): Promise<RateHit | null>;
}

export const RATE_STORE = Symbol('RateStore');
