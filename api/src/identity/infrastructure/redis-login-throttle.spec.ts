import Redis from 'ioredis';
import { RedisLoginThrottle } from './redis-login-throttle';

/** A Redis double whose MULTI … EXEC answers with the given reply (ioredis shape: [err, value][] or null). */
const redisAnswering = (reply: Array<[Error | null, unknown]> | null): Redis => {
  const chain = { get: () => chain, pttl: () => chain, exec: async () => reply };
  return { multi: () => chain } as unknown as Redis;
};

/** Coverage review 2026-12-19: lock time left from GET + PTTL (R§10). */
describe('RedisLoginThrottle lock time', () => {
  it('happy: 5 failures with 2.5 s left → 3 s (rounded up)', async () => {
    expect(await new RedisLoginThrottle(redisAnswering([[null, '5'], [null, 2500]])).lockedFor('1.1.1.1', 'a@b.c')).toBe(3);
  });

  it('edge: at the limit but no TTL on the key → the whole 15-min window (900 s)', async () => {
    expect(await new RedisLoginThrottle(redisAnswering([[null, '5'], [null, -1]])).passwordLockedFor('u1')).toBe(900);
  });

  it('edge: an empty reply (no count, no ttl) → not locked', async () => {
    expect(await new RedisLoginThrottle(redisAnswering([])).lockedFor('1.1.1.1', 'a@b.c')).toBe(0);
  });

  it('negative (fail-open): EXEC answers null → not locked', async () => {
    expect(await new RedisLoginThrottle(redisAnswering(null)).passwordLockedFor('u1')).toBe(0);
  });

  it('edge: 4 failures → not locked whatever the TTL', async () => {
    expect(await new RedisLoginThrottle(redisAnswering([[null, '4'], [null, 99_000]])).lockedFor('1.1.1.1', 'a@b.c')).toBe(0);
  });
});

/** A Redis double that records the MULTI chain and answers EXEC with the given reply. */
const redisRecording = (reply: Array<[Error | null, unknown]> | null) => {
  const calls: string[] = [];
  const chain: Record<string, unknown> = {};
  for (const m of ['incr', 'pexpire', 'pttl', 'get']) {
    chain[m] = (...a: unknown[]) => {
      calls.push(`${m}:${a.join(',')}`);
      return chain;
    };
  }
  chain.exec = async () => reply;
  const evals: unknown[][] = [];
  const redis = {
    multi: () => chain,
    eval: async (...a: unknown[]) => {
      evals.push(a);
      return 1;
    },
  } as unknown as Redis;
  return { redis, calls, evals };
};

/** Review B4: the attempt is reserved with an atomic INCR before the password is checked (R§10). */
describe('RedisLoginThrottle reservations', () => {
  it('happy: the 5th reserved attempt is allowed (0), the 6th is refused with the seconds left', async () => {
    const ok = redisRecording([[null, 5], [null, 1], [null, 800_000]]);
    expect(await new RedisLoginThrottle(ok.redis).reservePasswordAttempt('u1')).toBe(0);
    const locked = redisRecording([[null, 6], [null, 0], [null, 2500]]);
    expect(await new RedisLoginThrottle(locked.redis).reservePasswordAttempt('u1')).toBe(3);
    expect(locked.calls.some((c) => c.startsWith('incr:') && c.includes('pwfail:u1'))).toBe(true);
  });

  it('edge: a refused attempt on a key without a TTL → the whole 15-min window (900 s)', async () => {
    const r = redisRecording([[null, 6], [null, 0], [null, -1]]);
    expect(await new RedisLoginThrottle(r.redis).reserveAttempt('1.1.1.1', 'a@b.c')).toBe(900);
  });

  it('negative (fail-open): EXEC answers null → the attempt is allowed', async () => {
    expect(await new RedisLoginThrottle(redisRecording(null).redis).reservePasswordAttempt('u1')).toBe(0);
  });

  it('happy: release runs one guarded script on the right key; recordFailure now counts the e-mail total only', async () => {
    const r = redisRecording([]);
    const t = new RedisLoginThrottle(r.redis);
    await t.releasePasswordAttempt('u1');
    expect(r.evals).toHaveLength(1);
    expect(String(r.evals[0][2])).toContain('pwfail:u1');
    const f = redisRecording([]);
    await new RedisLoginThrottle(f.redis).recordFailure('1.1.1.1', 'a@b.c');
    expect(f.calls.filter((c) => c.startsWith('incr:'))).toHaveLength(1);
  });
});
