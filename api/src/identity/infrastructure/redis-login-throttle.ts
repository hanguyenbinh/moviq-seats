import { createHash } from 'node:crypto';
import Redis from 'ioredis';
import { LoginThrottle } from '../application/login-throttle';
import { emailKey } from '../domain/user';
import { KEY_PREFIX } from '../../shared/infrastructure/cache/redis.client';

const WINDOW_MS = 15 * 60 * 1000;
const PAIR_LIMIT = 5;
const EMAIL_SLOW_AT = 50;
const PASSWORD_LIMIT = 5;
/** Same budget as the cache (R§9): a stalled Redis never blocks a login. */
const TIMEOUT_MS = 50;

const RELEASE = `if redis.call('EXISTS', KEYS[1]) == 1 then
  if redis.call('DECR', KEYS[1]) <= 0 then redis.call('DEL', KEYS[1]) end
end
return 1`;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Fixed 15-min windows in Redis (R§10; keys of data-model.md): `loginfail:{sha256(lower(email))}:{ip}`,
 * `loginfail:{sha256(lower(email))}`, `pwfail:{userId}`. Fails open: an unreachable Redis counts nothing and locks
 * nothing (R§11, R§17).
 */
export class RedisLoginThrottle implements LoginThrottle {
  constructor(private readonly redis: Redis) {}

  async lockedFor(ip: string, email: string): Promise<number> {
    return this.lockLeft(this.pairKey(ip, email), PAIR_LIMIT);
  }

  async emailSlowed(email: string): Promise<boolean> {
    const n = await this.safe(() => this.redis.get(this.emailTotalKey(email)), null);
    return Number(n ?? 0) >= EMAIL_SLOW_AT;
  }

  async reserveAttempt(ip: string, email: string): Promise<number> {
    return this.reserve(this.pairKey(ip, email), PAIR_LIMIT);
  }

  async releaseAttempt(ip: string, email: string): Promise<void> {
    await this.release(this.pairKey(ip, email));
  }

  async recordFailure(_ip: string, email: string): Promise<void> {
    const total = this.emailTotalKey(email);
    await this.safe(() => this.redis.multi().incr(total).pexpire(total, WINDOW_MS, 'NX').exec(), null);
  }

  async reset(ip: string, email: string): Promise<void> {
    await this.safe(() => this.redis.del(this.pairKey(ip, email)), 0);
  }

  async passwordLockedFor(userId: string): Promise<number> {
    return this.lockLeft(this.passwordKey(userId), PASSWORD_LIMIT);
  }

  async reservePasswordAttempt(userId: string): Promise<number> {
    return this.reserve(this.passwordKey(userId), PASSWORD_LIMIT);
  }

  async releasePasswordAttempt(userId: string): Promise<void> {
    await this.release(this.passwordKey(userId));
  }

  /** One atomic INCR (+ window on first use): attempt n ≤ limit goes on, n > limit is refused with the lock time left. */
  private async reserve(key: string, limit: number): Promise<number> {
    const res = await this.safe(() => this.redis.multi().incr(key).pexpire(key, WINDOW_MS, 'NX').pttl(key).exec(), null);
    if (!res) return 0;
    const count = Number(res[0]?.[1] ?? 0);
    const ttl = Number(res[2]?.[1] ?? -1);
    if (count <= limit) return 0;
    return ttl > 0 ? Math.ceil(ttl / 1000) : Math.ceil(WINDOW_MS / 1000);
  }

  /** DECR that never creates a key (the window may have expired) and never leaves a count of 0 or less. */
  private async release(key: string): Promise<void> {
    await this.safe(() => this.redis.eval(RELEASE, 1, key), 0);
  }

  private async lockLeft(key: string, limit: number): Promise<number> {
    const res = await this.safe(() => this.redis.multi().get(key).pttl(key).exec(), null);
    if (!res) return 0;
    const count = Number(res[0]?.[1] ?? 0);
    const ttl = Number(res[1]?.[1] ?? -1);
    if (count < limit) return 0;
    return ttl > 0 ? Math.ceil(ttl / 1000) : Math.ceil(WINDOW_MS / 1000);
  }

  private pairKey(ip: string, email: string): string {
    return `${KEY_PREFIX}loginfail:${sha256(emailKey(email))}:${ip}`;
  }

  private emailTotalKey(email: string): string {
    return `${KEY_PREFIX}loginfail:${sha256(emailKey(email))}`;
  }

  private passwordKey(userId: string): string {
    return `${KEY_PREFIX}pwfail:${userId}`;
  }

  private async safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        fn(),
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), TIMEOUT_MS);
        }),
      ]);
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }
}
