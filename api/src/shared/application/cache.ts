/** Cache-aside port (R§9). Values are versioned; the DB is the only source of truth. */
export interface CacheEntry<T> {
  v: number;
  data: T;
  stale: boolean;
}

export interface CachePort {
  /** Read with single-flight refill; `minVersion` never accepts `v < minVersion`. */
  getOrLoad<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<{ v: number; data: T } | null>,
    opts?: { minVersion?: number; allowStale?: boolean },
  ): Promise<CacheEntry<T> | null>;
  /** After commit only: floor = max(floor, version). Never throws: a failed raise is logged and left to the outbox repair. */
  raiseFloor(key: string, version: number): Promise<void>;
  /** The outbox repair (R§7, R§9): as `raiseFloor`, but rejects when neither the raise nor the DEL reached Redis, so the delivery retries. */
  raiseFloorStrict(key: string, version: number): Promise<void>;
  incr(counter: string): Promise<number>;
  get(counter: string): Promise<number>;
  del(key: string): Promise<void>;
  /** Plain marker (negative cache, R§9 `event:{id}:none`): false when absent or Redis is unreachable. */
  exists(key: string): Promise<boolean>;
  /** Sets a marker with a TTL; a Redis failure is ignored (the DB stays the source of truth). */
  mark(key: string, ttlMs: number): Promise<void>;
}
