import { v7 as uuidv7 } from 'uuid';
import { CacheEntry, CachePort } from '../../../src/shared/application/cache';
import { Clock } from '../../../src/shared/application/clock';
import { IdGenerator } from '../../../src/shared/application/id-generator';
import { OutboxMessage, OutboxWriter } from '../../../src/shared/application/outbox';
import { LockedUser, ReadScope, Tx, UnitOfWork } from '../../../src/shared/application/unit-of-work';
import { PasswordHasher } from '../../../src/identity/application/password-hasher';
import { TokenClaims, TokenIssuer } from '../../../src/identity/application/token-issuer';

/** In-memory port fakes for unit specs (R§2). Repository fakes sit next to each module's ports. */

export class FixedClock implements Clock {
  constructor(public current = new Date('2026-12-19T10:00:00.000Z')) {}
  now(): Date {
    return new Date(this.current);
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class FakeIds implements IdGenerator {
  next(): string {
    return uuidv7();
  }
}

export class FakeHasher implements PasswordHasher {
  async hash(plain: string): Promise<string> {
    return `hashed:${plain}`;
  }
  async verify(plain: string, hash: string): Promise<boolean> {
    return hash === `hashed:${plain}`;
  }
}

export class FakeTokens implements TokenIssuer {
  issued: TokenClaims[] = [];
  async issue(claims: TokenClaims): Promise<string> {
    this.issued.push(claims);
    return `token:${claims.sub}:${claims.tv}`;
  }
}

export class FakeOutbox implements OutboxWriter {
  messages: OutboxMessage[] = [];
  async append(_tx: Tx, message: OutboxMessage): Promise<void> {
    this.messages.push(message);
  }
  types(): string[] {
    return this.messages.map((m) => m.type);
  }
}

export class FakeCache implements CachePort {
  store = new Map<string, { v: number; data: unknown; floor: number }>();
  counters = new Map<string, number>();
  async getOrLoad<T>(
    key: string,
    _ttlMs: number,
    load: () => Promise<{ v: number; data: T } | null>,
    opts: { minVersion?: number } = {},
  ): Promise<CacheEntry<T> | null> {
    const hit = this.store.get(key);
    if (hit && hit.v >= hit.floor && hit.v >= (opts.minVersion ?? 0)) return { v: hit.v, data: hit.data as T, stale: false };
    const loaded = await load();
    if (!loaded) return null;
    this.store.set(key, { ...loaded, floor: hit?.floor ?? 0 });
    return { ...loaded, stale: false };
  }
  /** Redis unreachable: the after-commit `raiseFloor` swallows it, `raiseFloorStrict` (outbox repair) rethrows. */
  redisDown = false;
  async raiseFloorStrict(key: string, version: number): Promise<void> {
    if (this.redisDown) throw new Error('cache floor not raised');
    await this.raiseFloor(key, version);
  }
  async raiseFloor(key: string, version: number): Promise<void> {
    if (this.redisDown) return;
    const hit = this.store.get(key);
    this.store.set(key, { v: hit?.v ?? 0, data: hit?.data, floor: Math.max(hit?.floor ?? 0, version) });
  }
  async incr(counter: string): Promise<number> {
    const n = (this.counters.get(counter) ?? 0) + 1;
    this.counters.set(counter, n);
    return n;
  }
  async get(counter: string): Promise<number> {
    return this.counters.get(counter) ?? 0;
  }
  async del(key: string): Promise<void> {
    this.store.delete(key);
    this.marks.delete(key);
  }
  marks = new Set<string>();
  async exists(key: string): Promise<boolean> {
    return this.marks.has(key);
  }
  async mark(key: string, _ttlMs: number): Promise<void> {
    this.marks.add(key);
  }
}

/** In-memory UnitOfWork for unit specs: records locks, runs after-commit hooks after a successful callback. */
export class FakeUnitOfWork implements UnitOfWork {
  commits = 0;
  rollbacks = 0;
  lockedEvents: string[][] = [];
  lockedUsers: Array<{ ids: string[]; mode: 'share' | 'update' }> = [];
  users = new Map<string, LockedUser>();
  /** Every lock in call order: `events:<ids>` / `users:<ids>` (R§4 lock order). */
  lockLog: string[] = [];

  async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const after: Array<() => Promise<void> | void> = [];
    const last: Array<() => Promise<void>> = [];
    const tx: Tx = {
      kind: 'write',
      lockEvents: async (ids) => {
        this.lockedEvents.push([...ids].sort());
        this.lockLog.push(`events:${[...ids].sort().join(',')}`);
      },
      lockUserSet: async (ids, mode) => {
        this.lockedUsers.push({ ids: [...ids].sort(), mode });
        this.lockLog.push(`users:${[...ids].sort().join(',')}`);
        return [...ids].sort().flatMap((id) => (this.users.has(id) ? [this.users.get(id)!] : []));
      },
      afterCommit: (f) => {
        after.push(f);
      },
      beforeCommit: (f) => {
        last.push(f);
      },
    };
    try {
      const result = await fn(tx);
      for (const f of last) await f();
      this.commits += 1;
      for (const f of after) await f();
      return result;
    } catch (e) {
      this.rollbacks += 1;
      throw e;
    }
  }

  async readSnapshot<T>(fn: (scope: ReadScope) => Promise<T>): Promise<T> {
    return fn({ kind: 'snapshot' });
  }

  read(): ReadScope {
    return { kind: 'read' };
  }
}
