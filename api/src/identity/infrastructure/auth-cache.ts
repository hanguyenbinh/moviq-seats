import { AuthCache } from '../application/auth-cache';
import { CachePort } from '../../shared/application/cache';

/** `user:{id}:auth` (R§9): raise_floor to the new version after commit; the cache-invalidator repeats it (repair). */
export class RedisAuthCache implements AuthCache {
  constructor(private readonly cache: CachePort) {}

  invalidate(userId: string, version: number): Promise<void> {
    return this.cache.raiseFloor(`user:${userId}:auth`, version);
  }
}
