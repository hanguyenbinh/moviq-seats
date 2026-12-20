import { createHash } from 'node:crypto';
import Redis from 'ioredis';
import { RateHit, RateStore } from '../../application/rate-store';
import { KEY_PREFIX } from '../cache/redis.client';

const HIT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { c, redis.call('PTTL', KEYS[1]) }
`;
const TIMEOUT_MS = 100;

/** `rl:*` fixed windows with hashed keys (R§11; T036). Redis down or slow → null (the limiter fails open). */
export class RedisRateStore implements RateStore {
  constructor(private readonly redis: Redis) {}

  async hit(key: string, windowMs: number): Promise<RateHit | null> {
    const window = Math.floor(Date.now() / windowMs);
    const hashed = createHash('sha256').update(key).digest('hex').slice(0, 32);
    const redisKey = `${KEY_PREFIX}rl:${hashed}:${window}`;
    let timer: NodeJS.Timeout | undefined;
    try {
      const [count, pttl] = (await Promise.race([
        this.redis.eval(HIT, 1, redisKey, windowMs),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('rate store timeout')), TIMEOUT_MS);
        }),
      ])) as [number, number];
      return { count, resetMs: pttl > 0 ? pttl : windowMs };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
