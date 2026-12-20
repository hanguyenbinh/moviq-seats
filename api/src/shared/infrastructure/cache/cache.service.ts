import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { CacheEntry, CachePort } from '../../application/cache';
import { Hooks } from '../../application/hooks';
import { Breaker } from './breaker';
import { parseEnvelope } from './envelope';
import { RAISE_FLOOR, REFILL, RELEASE_LOCK } from './lua';
import { EPOCH_KEY, KEY_PREFIX } from './redis.client';
import { SingleFlight } from './single-flight';

const COMMAND_TIMEOUT_MS = 50;
const SWR_MS = 2000;
const LOCK_MS = 2000;
const WAIT_FOR_REFILL_MS = 200;
const FLOOR_ONLY_TTL_MS = 60000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CacheUnavailable extends Error {
  constructor() {
    super('cache unavailable (breaker open)');
    this.name = 'CacheUnavailable';
  }
}

export interface CacheLogger {
  warn(obj: object, msg: string): void;
}

type Loaded<T> = { v: number; data: T } | null;

/** Cache-aside over Redis (R§9; T034). The DB is the only source of truth; every Redis failure falls back to it. */
export class RedisCache implements CachePort {
  private readonly breaker: Breaker;
  /** Bumped when a write could not reach Redis (raise_floor and DEL failed) or the breaker closed. */
  private dirtySeq = 0;
  /** The `dirtySeq` an epoch INCR has already covered; the INCR is owed while the two differ. */
  private bumpedSeq = 0;
  private readonly flights = new SingleFlight<unknown>();

  constructor(
    private readonly redis: Redis,
    private readonly hooks: Hooks,
    private readonly logger: CacheLogger = { warn: () => undefined },
  ) {
    this.breaker = new Breaker(() => {
      this.dirtySeq += 1;
    });
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.breaker.canTry(Date.now())) throw new CacheUnavailable();
    let timer: NodeJS.Timeout | undefined;
    try {
      const value = await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('redis command timeout')), COMMAND_TIMEOUT_MS);
        }),
      ]);
      this.breaker.success();
      await this.bumpEpochIfOwed();
      return value;
    } catch (e) {
      this.breaker.failure(Date.now());
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Epoch INCR owed after a write could not reach Redis (R§9). The debt is cleared only once the INCR resolved; a
   * failed or slow INCR (same timeout) leaves it owed for the next call and never fails the caller's own command.
   */
  private async bumpEpochIfOwed(): Promise<void> {
    const seq = this.dirtySeq;
    if (seq === this.bumpedSeq) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.redis.incr(EPOCH_KEY),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('redis command timeout')), COMMAND_TIMEOUT_MS);
        }),
      ]);
      this.bumpedSeq = Math.max(this.bumpedSeq, seq);
    } catch (e) {
      this.logger.warn({ err: e }, 'cache epoch bump failed; retried on the next call');
    } finally {
      clearTimeout(timer);
    }
  }

  private ttl(ms: number): number {
    return Math.max(1, Math.round(ms * (0.9 + Math.random() * 0.2)));
  }

  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<Loaded<T>>,
    opts: { minVersion?: number; allowStale?: boolean } = {},
  ): Promise<CacheEntry<T> | null> {
    let epoch: number;
    let raw: string | null;
    try {
      const [value, ep] = await this.call(() => this.redis.mget(KEY_PREFIX + key, EPOCH_KEY));
      raw = value;
      epoch = Number(ep ?? 0);
    } catch {
      return this.fromDb(load);
    }
    const env = parseEnvelope<T>(raw);
    if (env && env.e === epoch && env.v !== undefined && env.data !== undefined) {
      const okMin = opts.minVersion === undefined || env.v >= opts.minVersion;
      if (env.v >= env.floor && okMin) return { v: env.v, data: env.data, stale: false };
      const neverStale = key.endsWith(':auth');
      const swr =
        !neverStale &&
        opts.minVersion === undefined &&
        opts.allowStale !== false &&
        Date.now() - env.raisedAt < SWR_MS;
      if (swr) {
        void this.flights.run(`${key}@${epoch}`, () => this.refill(key, ttlMs, load, epoch)).catch(() => undefined);
        return { v: env.v, data: env.data, stale: true };
      }
    }
    const shared = (await this.flights.run(`${key}@${epoch}`, () => this.refill(key, ttlMs, load, epoch))) as Loaded<T>;
    if (shared && (opts.minVersion === undefined || shared.v >= opts.minVersion)) {
      return { v: shared.v, data: shared.data, stale: false };
    }
    if (shared === null) return null;
    return this.fromDb(load);
  }

  private async fromDb<T>(load: () => Promise<Loaded<T>>): Promise<CacheEntry<T> | null> {
    const row = await load();
    return row ? { v: row.v, data: row.data, stale: false } : null;
  }

  /** Miss path: lock NX with an owner token → DB read → Lua refill guarded by epoch and floor (R§9). */
  private async refill<T>(key: string, ttlMs: number, load: () => Promise<Loaded<T>>, epoch: number): Promise<Loaded<T>> {
    const lockKey = `${KEY_PREFIX}lock:${key}`;
    const token = uuidv7();
    let locked = false;
    try {
      locked = (await this.call(() => this.redis.set(lockKey, token, 'PX', LOCK_MS, 'NX'))) === 'OK';
    } catch {
      return load();
    }
    if (!locked) {
      const deadline = Date.now() + WAIT_FOR_REFILL_MS;
      while (Date.now() < deadline) {
        await sleep(50);
        const env = await this.call(() => this.redis.get(KEY_PREFIX + key))
          .then((r) => parseEnvelope<T>(r))
          .catch(() => null);
        if (env && env.e === epoch && env.v !== undefined && env.data !== undefined && env.v >= env.floor) {
          return { v: env.v, data: env.data };
        }
      }
      return load();
    }
    try {
      const row = await load();
      await this.hooks.point('afterDbReadBeforeRefill');
      if (row) {
        await this.call(() =>
          this.redis.eval(REFILL, 2, KEY_PREFIX + key, EPOCH_KEY, epoch, row.v, JSON.stringify(row.data), this.ttl(ttlMs)),
        ).catch((e) => this.logger.warn({ err: e, key }, 'cache refill failed'));
      }
      return row;
    } finally {
      await this.call(() => this.redis.eval(RELEASE_LOCK, 1, lockKey, token)).catch(() => undefined);
    }
  }

  /** After commit only (R§9): floor = max(floor, version); refused → DEL; that refused too → dirty (epoch INCR later). */
  async raiseFloor(key: string, version: number): Promise<void> {
    await this.raise(key, version);
  }

  /** The outbox repair (R§7, R§9): the delivery must not be acked while the key is neither raised nor deleted. */
  async raiseFloorStrict(key: string, version: number): Promise<void> {
    if (!(await this.raise(key, version))) throw new Error('cache floor not raised');
  }

  /** true when the floor was raised or the key deleted; false when both failed (the epoch bump is then owed). */
  private async raise(key: string, version: number): Promise<boolean> {
    try {
      await this.call(() =>
        this.redis.eval(RAISE_FLOOR, 2, KEY_PREFIX + key, EPOCH_KEY, version, Date.now(), FLOOR_ONLY_TTL_MS),
      );
      return true;
    } catch (e) {
      this.logger.warn({ err: e, key }, 'raise_floor failed; deleting the key');
    }
    try {
      await this.call(() => this.redis.del(KEY_PREFIX + key));
      return true;
    } catch (e) {
      this.dirtySeq += 1;
      this.logger.warn({ err: e, key }, 'cache DEL failed; epoch bump pending');
      return false;
    }
  }

  async incr(counter: string): Promise<number> {
    return this.call(() => this.redis.incr(KEY_PREFIX + counter));
  }

  async get(counter: string): Promise<number> {
    return Number((await this.call(() => this.redis.get(KEY_PREFIX + counter))) ?? 0);
  }

  async del(key: string): Promise<void> {
    await this.call(() => this.redis.del(KEY_PREFIX + key));
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await this.call(() => this.redis.exists(KEY_PREFIX + key))) === 1;
    } catch {
      return false;
    }
  }

  async mark(key: string, ttlMs: number): Promise<void> {
    await this.call(() => this.redis.set(KEY_PREFIX + key, '1', 'PX', this.ttl(ttlMs))).catch((e) =>
      this.logger.warn({ err: e, key }, 'cache marker failed'),
    );
  }
}
