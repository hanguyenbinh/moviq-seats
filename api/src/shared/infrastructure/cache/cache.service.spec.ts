import Redis from 'ioredis';
import { NO_HOOKS } from '../../application/hooks';
import { RedisCache } from './cache.service';
import { EPOCH_KEY } from './redis.client';

type Behaviour = { epochIncr: Array<'ok' | 'reject' | 'hang'>; evalFails: boolean };

/** A Redis double: counters live in `counters`; the epoch INCR follows the scripted behaviour. */
const fakeRedis = (b: Behaviour) => {
  const epochIncrs: number[] = [];
  const redis = {
    get: async () => '7',
    eval: async () => {
      if (b.evalFails) throw new Error('redis down');
      return 1;
    },
    del: async () => {
      if (b.evalFails) throw new Error('redis down');
      return 1;
    },
    incr: (key: string) => {
      if (key !== EPOCH_KEY) return Promise.resolve(1);
      const step = b.epochIncr.shift() ?? 'ok';
      epochIncrs.push(Date.now());
      if (step === 'reject') return Promise.reject(new Error('incr failed'));
      if (step === 'hang') return new Promise<number>(() => undefined);
      return Promise.resolve(epochIncrs.length);
    },
  } as unknown as Redis;
  return { redis, epochIncrs };
};

/** Review B2: the epoch INCR is owed until it succeeds (R§9, "INCRs the epoch on its next successful Redis call"). */
describe('RedisCache epoch bump after a failed raise_floor + DEL', () => {
  const dirtyCache = async (b: Behaviour) => {
    const { redis, epochIncrs } = fakeRedis(b);
    const warns: string[] = [];
    const cache = new RedisCache(redis, NO_HOOKS, { warn: (_o, m) => void warns.push(m) });
    await cache.raiseFloor('k', 1); // eval and DEL both fail → dirty
    b.evalFails = false;
    return { cache, epochIncrs, warns };
  };

  it('happy: the next successful call INCRs the epoch once, and not again after that', async () => {
    const { cache, epochIncrs } = await dirtyCache({ epochIncr: ['ok'], evalFails: true });
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(1);
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(1);
  });

  it('negative: the INCR rejects once → the original result is returned, dirty stays, the next call INCRs again', async () => {
    const { cache, epochIncrs } = await dirtyCache({ epochIncr: ['reject', 'ok'], evalFails: true });
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(1);
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(2);
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(2);
  });

  it('negative: a failing INCR is not a breaker failure of the original command', async () => {
    const b: Behaviour = { epochIncr: Array(20).fill('reject'), evalFails: true };
    const { cache } = await dirtyCache(b);
    for (let i = 0; i < 10; i++) await expect(cache.get('c')).resolves.toBe(7);
  });

  it('edge: an INCR that hangs is cut by the command timeout; the call still answers and the INCR is retried', async () => {
    const { cache, epochIncrs } = await dirtyCache({ epochIncr: ['hang', 'ok'], evalFails: true });
    const t0 = Date.now();
    expect(await cache.get('c')).toBe(7);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(2);
  });
});

/** Review D3: the outbox repair must not ack a delivery whose floor never reached Redis (R§7, R§9). */
describe('RedisCache.raiseFloorStrict (outbox repair)', () => {
  const make = (b: Behaviour) => {
    const { redis, epochIncrs } = fakeRedis(b);
    return { cache: new RedisCache(redis, NO_HOOKS), epochIncrs };
  };
  const strict = (cache: RedisCache) => (async () => cache.raiseFloorStrict('k', 3))();

  it('happy: raise_floor succeeded → resolves', async () => {
    const { cache } = make({ epochIncr: [], evalFails: false });
    await expect(strict(cache)).resolves.toBeUndefined();
  });

  it('negative: raise_floor and DEL both fail → rejects, and the epoch bump stays owed (dirty, same as raiseFloor)', async () => {
    const b: Behaviour = { epochIncr: ['ok'], evalFails: true };
    const { cache, epochIncrs } = make(b);
    await expect(strict(cache)).rejects.toThrow('cache floor not raised');
    b.evalFails = false;
    expect(await cache.get('c')).toBe(7);
    expect(epochIncrs).toHaveLength(1);
  });

  it('edge: raise_floor fails but DEL succeeds → the key is gone, which repairs it: resolves', async () => {
    const calls: string[] = [];
    const redis = {
      eval: async () => {
        calls.push('eval');
        throw new Error('script refused');
      },
      del: async () => {
        calls.push('del');
        return 1;
      },
      incr: async () => 1,
    } as unknown as Redis;
    await expect(new RedisCache(redis, NO_HOOKS).raiseFloorStrict('k', 3)).resolves.toBeUndefined();
    expect(calls).toEqual(['eval', 'del']);
  });

  it('negative: the swallowing raiseFloor still resolves when both fail (after-commit path unchanged)', async () => {
    const { cache } = make({ epochIncr: [], evalFails: true });
    await expect(cache.raiseFloor('k', 3)).resolves.toBeUndefined();
  });
});
