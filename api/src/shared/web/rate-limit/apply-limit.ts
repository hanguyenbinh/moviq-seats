import type { Response } from 'express';
import { RateStore } from '../../application/rate-store';
import { DomainError } from '../../domain/domain-error';
import { RateLimit } from './profiles';

/** Counts one hit; sets RateLimit-* headers; over the limit → 429 RATE_LIMITED + Retry-After (R§11). */
export async function applyLimit(store: RateStore, res: Response, key: string, limit: RateLimit): Promise<void> {
  const hit = await store.hit(key, limit.windowSec * 1000);
  if (!hit) return; // Redis down → fail open (recorded risk, R§11)
  const resetSec = Math.max(1, Math.ceil(hit.resetMs / 1000));
  res.setHeader('RateLimit-Limit', String(limit.limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, limit.limit - hit.count)));
  res.setHeader('RateLimit-Reset', String(resetSec));
  if (hit.count > limit.limit) throw new DomainError('RATE_LIMITED', { retryAfter: resetSec });
}
