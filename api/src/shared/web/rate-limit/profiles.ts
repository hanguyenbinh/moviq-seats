/** The profile names the config accepts (RATE_LIMIT_PROFILE). */
export const RATE_LIMIT_PROFILES = ['default', 'test', 'e2e', 'load', 'limits', 'stress'] as const;
export type RateLimitProfile = (typeof RATE_LIMIT_PROFILES)[number];

export type RateRule = 'ipAny' | 'register' | 'login' | 'createEvent' | 'seats' | 'adminWrite';

export interface RateLimit {
  limit: number;
  windowSec: number;
}

const DEFAULT: Record<RateRule, RateLimit> = {
  ipAny: { limit: 300, windowSec: 60 },
  register: { limit: 5, windowSec: 600 },
  login: { limit: 10, windowSec: 60 },
  createEvent: { limit: 10, windowSec: 60 },
  seats: { limit: 30, windowSec: 60 },
  adminWrite: { limit: 60, windowSec: 60 },
};

// `stress` (L10, a fixed request rate): limits high enough that the test measures the system, not the limiter.
const FACTOR: Record<RateLimitProfile, number> = { default: 1, limits: 1, test: 100, e2e: 100, load: 50, stress: 1000 };

/** R§11 table for `default`; `test`/`e2e` ×100, `load` ×50, `stress` ×1000, `limits` = default (T036). */
export function limitsFor(profile: RateLimitProfile): Record<RateRule, RateLimit> {
  const f = FACTOR[profile] ?? 1;
  return Object.fromEntries(
    Object.entries(DEFAULT).map(([rule, l]) => [rule, { limit: l.limit * f, windowSec: l.windowSec }]),
  ) as Record<RateRule, RateLimit>;
}
