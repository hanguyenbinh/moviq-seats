import { FakeIds, FakeUnitOfWork, FixedClock } from '../../../test/support/fakes';
import { DomainError } from '../domain/domain-error';
import { CommandRunner, CommandRequest } from './command-runner';
import { NO_HOOKS } from './hooks';
import { ClaimRow, IdempotencyStore, NewClaim } from './idempotency-store';

/** In-memory idempotency_key rows; `onFind` lets a case change a row between the runner's steps. */
class MemoryStore implements IdempotencyStore {
  rows = new Map<string, ClaimRow & { userId: string }>();
  refuseInsert = false;
  refuseComplete = false;
  onFind?: (key: string, n: number) => ClaimRow | null | undefined;
  finds = 0;
  released: string[] = [];

  async find(userId: string, key: string): Promise<ClaimRow | null> {
    this.finds += 1;
    const forced = this.onFind?.(key, this.finds);
    if (forced !== undefined) return forced;
    const r = this.rows.get(`${userId}:${key}`);
    return r ? { ...r } : null;
  }
  async insert(c: NewClaim): Promise<boolean> {
    if (this.refuseInsert || this.rows.has(`${c.userId}:${c.key}`)) return false;
    this.rows.set(`${c.userId}:${c.key}`, {
      userId: c.userId,
      status: 'IN_PROGRESS',
      requestHash: c.requestHash,
      leaseToken: c.leaseToken,
      lockedUntil: c.lockedUntil,
      expiresAt: c.expiresAt,
      responseStatus: null,
      responseBody: null,
    });
    return true;
  }
  async takeOver(): Promise<boolean> {
    return false;
  }
  async complete(_tx: unknown, userId: string, key: string, token: string, status: number, body: unknown): Promise<boolean> {
    const r = this.rows.get(`${userId}:${key}`);
    if (this.refuseComplete || !r || r.leaseToken !== token) return false;
    Object.assign(r, { status: 'COMPLETED', responseStatus: status, responseBody: body });
    return true;
  }
  async release(userId: string, key: string): Promise<void> {
    this.released.push(key);
    this.rows.delete(`${userId}:${key}`);
  }
  async heartbeat(_u: string, _k: string, _t: string, _until: Date): Promise<boolean> {
    return true;
  }
}

const clock = new FixedClock();
const later = () => new Date(clock.now().getTime() + 3600_000);
const completed = (o: Partial<ClaimRow> = {}): ClaimRow => ({
  status: 'COMPLETED',
  requestHash: 'h',
  leaseToken: 't',
  lockedUntil: later(),
  expiresAt: later(),
  responseStatus: 201,
  responseBody: { id: 'x' },
  ...o,
});

const req = (o: Partial<CommandRequest> = {}): CommandRequest => ({
  userId: 'u1',
  key: 'k-1',
  method: 'POST',
  route: '/events',
  hashInput: { title: 'A' },
  requestId: 'r-1',
  ...o,
});

/** Coverage review 2026-12-19: CommandRunner branches the int specs do not reach (R§5; T031). */
describe('CommandRunner (unit, in-memory store)', () => {
  let store: MemoryStore;
  let runner: CommandRunner;
  const present = async (stored: unknown) => ({ presented: stored });

  beforeEach(() => {
    store = new MemoryStore();
    runner = new CommandRunner(
      new FakeUnitOfWork(),
      store,
      { acquire: async () => () => undefined },
      NO_HOOKS,
      clock,
      new FakeIds(),
      { hmacSecret: 's', leaseMs: 60_000, heartbeatMs: 10_000 },
    );
  });

  /** The hash the runner writes for a request: taken from a first, real run. */
  const hashOf = async (r: CommandRequest) => {
    const s = new MemoryStore();
    const probe = new CommandRunner(new FakeUnitOfWork(), s, { acquire: async () => () => undefined }, NO_HOOKS, clock, new FakeIds(), {
      hmacSecret: 's',
      leaseMs: 60_000,
      heartbeatMs: 10_000,
    });
    await probe.run(r, async () => ({ status: 201, stored: {} }), present);
    return [...s.rows.values()][0].requestHash;
  };

  it('edge: an undefined array item hashes like null (as JSON.stringify) — the same key replays', async () => {
    const effect = jest.fn(async () => ({ status: 201, stored: { id: 'e1' } }));
    await runner.run(req({ hashInput: { ids: [undefined, 'a'] } }), effect, present);
    const again = await runner.run(req({ hashInput: { ids: [null, 'a'] } }), effect, present);
    expect(again).toEqual({ status: 201, body: { presented: { id: 'e1' } }, replayed: true });
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('happy: a body built inside the effect tx is the first response; present is not called (R§5)', async () => {
    const presentSpy = jest.fn(present);
    const res = await runner.run(req(), async () => ({ status: 201, stored: { id: 'e1' }, body: { id: 'e1', title: 'built in tx' } }), presentSpy);
    expect(res).toEqual({ status: 201, body: { id: 'e1', title: 'built in tx' }, replayed: false });
    expect(presentSpy).not.toHaveBeenCalled();
  });

  it('edge: the replay of a key whose first response came from the effect body resolves through present (R§5)', async () => {
    const effect = jest.fn(async () => ({ status: 201, stored: { id: 'e1' }, body: { id: 'e1', title: 'built in tx' } }));
    await runner.run(req(), effect, present);
    const again = await runner.run(req(), effect, present);
    expect(again).toEqual({ status: 201, body: { presented: { id: 'e1' } }, replayed: true });
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('edge: an effect body of undefined (204) is still the first response and present is not called', async () => {
    const presentSpy = jest.fn(async () => ({ read: 'after commit' }));
    const res = await runner.run(req(), async () => ({ status: 204, stored: {}, body: undefined }), presentSpy);
    expect(res).toEqual({ status: 204, body: undefined, replayed: false });
    expect(presentSpy).not.toHaveBeenCalled();
  });

  it('negative: an effect without a body keeps the old path: present builds the first response', async () => {
    const res = await runner.run(req(), async () => ({ status: 201, stored: { id: 'e1' } }), present);
    expect(res).toEqual({ status: 201, body: { presented: { id: 'e1' } }, replayed: false });
  });

  it('negative: an absent object field and a null field are different bodies → IDEMPOTENCY_KEY_MISMATCH', async () => {
    const effect = jest.fn(async () => ({ status: 201, stored: { id: 'e1' } }));
    await runner.run(req({ hashInput: { note: undefined } }), effect, present);
    await expect(runner.run(req({ hashInput: { note: null } }), effect, present)).rejects.toEqual(new DomainError('IDEMPOTENCY_KEY_MISMATCH'));
  });

  it('edge: a concurrent request completed between our insert and select → its answer is replayed', async () => {
    const h = await hashOf(req());
    store.refuseInsert = true;
    store.onFind = (_k, n) => (n === 1 ? null : completed({ requestHash: h, responseStatus: null, responseBody: { id: 'e9' } }));
    const effect = jest.fn();
    const res = await runner.run(req(), effect, present);
    expect(res).toEqual({ status: 200, body: { presented: { id: 'e9' } }, replayed: true });
    expect(effect).not.toHaveBeenCalled();
  });

  it('edge: a stored refusal without params replays code + params {} + this requestId', async () => {
    const h = await hashOf(req());
    store.onFind = () => completed({ requestHash: h, responseStatus: 409, responseBody: { code: 'EVENT_FULL' } });
    expect(await runner.run(req({ requestId: 'r-2' }), jest.fn(), present)).toEqual({
      status: 409,
      body: { code: 'EVENT_FULL', message: 'event full', params: {}, requestId: 'r-2' },
      replayed: true,
    });
  });

  it('negative: an expired IN_PROGRESS claim of another body → IDEMPOTENCY_KEY_MISMATCH', async () => {
    store.refuseInsert = true;
    store.onFind = () => ({ ...completed(), status: 'IN_PROGRESS', requestHash: 'other', lockedUntil: new Date(0) });
    await expect(runner.run(req(), jest.fn(), present)).rejects.toEqual(new DomainError('IDEMPOTENCY_KEY_MISMATCH'));
  });

  it('negative: the row keeps vanishing between insert and select → BUSY_RETRY after 3 loops', async () => {
    store.refuseInsert = true;
    store.onFind = () => null;
    await expect(runner.run(req(), jest.fn(), present)).rejects.toEqual(new DomainError('BUSY_RETRY'));
  });

  describe('runBulk', () => {
    const bulk = (o: Partial<CommandRequest> = {}) => ({ ...req({ route: '/admin/x/bulk', ...o }), action: 'cancel', ids: ['b', 'a', 'a'] });

    it('happy: ids deduplicated and sorted; a 4xx status from the item is ok:false; a domain refusal keeps its code', async () => {
      const res = await runner.runBulk(bulk(), async (id) => {
        if (id === 'a') return { status: 409, stored: {} };
        throw new DomainError('NOT_FOUND');
      });
      expect(res.body).toEqual({ results: [{ id: 'a', ok: false }, { id: 'b', ok: false, code: 'NOT_FOUND' }] });
    });

    it('negative: UNAUTHENTICATED from an item is not an item result — the run fails and the outer claim is released', async () => {
      await expect(
        runner.runBulk(bulk(), async () => {
          throw new DomainError('UNAUTHENTICATED');
        }),
      ).rejects.toEqual(new DomainError('UNAUTHENTICATED'));
      expect(store.released).toContain('k-1');
    });

    it('negative (review B3): an item that loses its lease stops the run with 503 BUSY_RETRY, is not stored as a failed item, and the retry finishes it', async () => {
      const real = store.complete.bind(store);
      let itemCompletes = 0;
      store.complete = async (tx, u, k, t, st, b) => {
        if (k.startsWith('bulk:') && ++itemCompletes === 2) {
          store.rows.delete(`${u}:${k}`); // item 'b' loses its lease: the row was taken over and removed
          return false;
        }
        return real(tx, u, k, t, st, b);
      };
      const seen: string[] = [];
      const item = async (id: string) => {
        seen.push(id);
        return { status: 200, stored: {} };
      };
      await expect(runner.runBulk(bulk(), item)).rejects.toEqual(new DomainError('BUSY_RETRY'));
      expect(store.released).toContain('k-1');
      const itemRows = [...store.rows.entries()].filter(([k]) => k.includes(':bulk:'));
      expect(itemRows.map(([, r]) => r.status)).toEqual(['COMPLETED']); // 'a' stays stored; 'b' is not a stored failure
      seen.length = 0;
      const res = await runner.runBulk(bulk(), item);
      expect(seen).toEqual(['b']); // 'a' replayed
      expect(res.body).toEqual({ results: [{ id: 'a', ok: true }, { id: 'b', ok: true }] });
    });

    it('negative (review B3): an item whose claim is held live by another run stops the run with 503 BUSY_RETRY', async () => {
      const item = jest.fn(async () => ({ status: 200, stored: {} }));
      const realInsert = store.insert.bind(store);
      store.insert = async (c) => {
        if (c.key.startsWith('bulk:')) {
          store.rows.set(`${c.userId}:${c.key}`, { userId: c.userId, ...completed(), status: 'IN_PROGRESS', requestHash: c.requestHash, responseStatus: null, responseBody: null });
          return false;
        }
        return realInsert(c);
      };
      await expect(runner.runBulk(bulk(), item)).rejects.toEqual(new DomainError('BUSY_RETRY'));
      expect(item).not.toHaveBeenCalled();
      expect(store.released).toContain('k-1');
    });

    it('edge (review B3): ids that differ only in case are one item, run under the lower-case id', async () => {
      const seen: string[] = [];
      const res = await runner.runBulk({ ...bulk(), ids: ['B', 'a', 'A', 'b'] }, async (id) => {
        seen.push(id);
        return { status: 200, stored: {} };
      });
      expect(seen).toEqual(['a', 'b']);
      expect(res.body).toEqual({ results: [{ id: 'a', ok: true }, { id: 'b', ok: true }] });
    });

    it('negative: the outer COMPLETED update finds no row → IDEMPOTENCY_IN_PROGRESS, claim released', async () => {
      const item = async () => ({ status: 200, stored: {} });
      const real = store.complete.bind(store);
      store.complete = async (tx, u, k, t, s, b) => (k === 'k-1' ? false : real(tx, u, k, t, s, b));
      await expect(runner.runBulk(bulk(), item)).rejects.toEqual(new DomainError('IDEMPOTENCY_IN_PROGRESS'));
      expect(store.released).toContain('k-1');
    });

    it('edge: the outer claim completed concurrently → replayed without running items', async () => {
      const item = jest.fn(async () => ({ status: 200, stored: {} }));
      await runner.runBulk(bulk(), item);
      const outer = store.rows.get('u1:k-1')!;
      const other = new MemoryStore();
      other.refuseInsert = true;
      other.onFind = (_k, n) => (n === 1 ? null : { ...outer });
      const r2 = new CommandRunner(new FakeUnitOfWork(), other, { acquire: async () => () => undefined }, NO_HOOKS, clock, new FakeIds(), {
        hmacSecret: 's',
        leaseMs: 60_000,
        heartbeatMs: 10_000,
      });
      expect((await r2.runBulk(bulk(), item)).replayed).toBe(true);
      expect(item).toHaveBeenCalledTimes(2);
    });

    it('edge: stored item rows replay — status null → ok, a stored non-error body on 4xx → INTERNAL, another hash → mismatch', async () => {
      const item = jest.fn(async () => ({ status: 200, stored: {} }));
      await runner.runBulk(bulk(), item);
      const itemKeys = [...store.rows.keys()].filter((k) => k.startsWith('u1:bulk:'));
      expect(itemKeys).toHaveLength(2);
      // A new outer key reuses no item key, so seed rows under the new derived keys by running once, then edit them.
      await runner.runBulk(bulk({ key: 'k-2' }), item);
      const k2Items = [...store.rows.entries()].filter(([k]) => k.startsWith('u1:bulk:') && !itemKeys.includes(k));
      Object.assign(k2Items[0][1], { responseStatus: null });
      Object.assign(k2Items[1][1], { responseStatus: 422, responseBody: 'oops' });
      store.rows.delete('u1:k-2');
      const res = await runner.runBulk(bulk({ key: 'k-2' }), item);
      expect((res.body as { results: unknown[] }).results).toEqual([
        { id: 'a', ok: true },
        { id: 'b', ok: false, code: 'INTERNAL' },
      ]);
      Object.assign(k2Items[0][1], { requestHash: 'other' });
      store.rows.delete('u1:k-2');
      await expect(runner.runBulk(bulk({ key: 'k-2' }), item)).rejects.toEqual(new DomainError('IDEMPOTENCY_KEY_MISMATCH'));
    });

    it('edge: a stored item refusal replays its code', async () => {
      const item = jest.fn(async () => ({ status: 200, stored: {} }));
      await runner.runBulk(bulk({ key: 'k-4' }), item);
      const itemRows = [...store.rows.entries()].filter(([k]) => k.startsWith('u1:bulk:'));
      for (const [, r] of itemRows) Object.assign(r, { responseStatus: 409, responseBody: { code: 'EVENT_FULL' } });
      store.rows.delete('u1:k-4');
      const res = await runner.runBulk(bulk({ key: 'k-4' }), item);
      expect((res.body as { results: unknown[] }).results).toEqual([
        { id: 'a', ok: false, code: 'EVENT_FULL' },
        { id: 'b', ok: false, code: 'EVENT_FULL' },
      ]);
      expect(item).toHaveBeenCalledTimes(2);
    });

    it('edge: an item loses its lease at commit but the row is COMPLETED by the other run → its stored answer is used', async () => {
      const real = store.complete.bind(store);
      store.complete = async (tx, u, k, t, st, b) => {
        if (!k.startsWith('bulk:')) return real(tx, u, k, t, st, b);
        // Another run completed this item first: the row is COMPLETED with a refusal; our guarded update hits 0 rows.
        Object.assign(store.rows.get(`${u}:${k}`)!, { status: 'COMPLETED', responseStatus: 404, responseBody: { code: 'NOT_FOUND' } });
        return false;
      };
      const res = await runner.runBulk(bulk({ key: 'k-5' }), async () => ({ status: 200, stored: {} }));
      expect((res.body as { results: unknown[] }).results).toEqual([
        { id: 'a', ok: false, code: 'NOT_FOUND' },
        { id: 'b', ok: false, code: 'NOT_FOUND' },
      ]);
    });

    it('edge: an item claim completed concurrently → replayed as the item result', async () => {
      const item = jest.fn(async () => ({ status: 200, stored: {} }));
      await runner.runBulk(bulk({ key: 'k-3' }), item);
      const rows = new Map(store.rows);
      store.rows.delete('u1:k-3');
      const itemRow = [...rows.entries()].find(([k]) => k.startsWith('u1:bulk:'))!;
      store.refuseInsert = true;
      let seen = 0;
      store.onFind = (key) => {
        if (key === 'k-3') return null;
        if (`u1:${key}` === itemRow[0] && seen++ === 0) return null;
        return undefined;
      };
      store.refuseInsert = false;
      const realInsert = store.insert.bind(store);
      store.insert = async (c) => (c.key.startsWith('bulk:') && `u1:${c.key}` === itemRow[0] ? false : realInsert(c));
      const res = await runner.runBulk(bulk({ key: 'k-3' }), item);
      expect((res.body as { results: Array<{ ok: boolean }> }).results.every((r) => r.ok)).toBe(true);
      expect(item).toHaveBeenCalledTimes(2);
    });
  });

  describe('failure paths that must not hide the original error (coverage review)', () => {
    const failingRelease = () => {
      store.release = jest.fn(async () => {
        throw new Error('db down');
      });
    };

    it('negative: a non-domain effect error is rethrown even when release fails', async () => {
      failingRelease();
      await expect(
        runner.run(req(), async () => {
          throw new Error('boom');
        }, present),
      ).rejects.toThrow('boom');
      expect(store.release).toHaveBeenCalledTimes(1);
    });

    it('negative: storing a refusal fails and release fails → the refusal still reaches the caller', async () => {
      failingRelease();
      store.refuseComplete = true;
      await expect(
        runner.run(req(), async () => {
          throw new DomainError('NOT_FOUND');
        }, present),
      ).rejects.toEqual(new DomainError('NOT_FOUND'));
      expect(store.release).toHaveBeenCalledTimes(1);
    });

    it('negative: storing a refusal throws → the claim is released and the refusal is rethrown', async () => {
      store.complete = jest.fn(async () => {
        throw new Error('tx failed');
      });
      await expect(
        runner.run(req(), async () => {
          throw new DomainError('NOT_FOUND');
        }, present),
      ).rejects.toEqual(new DomainError('NOT_FOUND'));
      expect(store.released).toEqual(['k-1']);
    });

    it('negative: a bulk run fails and the outer release fails → the item error propagates', async () => {
      failingRelease();
      await expect(
        runner.runBulk({ ...req(), action: 'x', ids: ['a'] }, async () => {
          throw new Error('busy');
        }),
      ).rejects.toThrow('busy');
    });

    it('edge: a long bulk run renews the outer lease; a failing heartbeat is ignored', async () => {
      jest.useFakeTimers();
      try {
        const beats: Date[] = [];
        store.heartbeat = jest.fn(async (_u, _k, _t, until: Date) => {
          beats.push(until);
          throw new Error('db blip');
        });
        const res = runner.runBulk({ ...req(), action: 'x', ids: ['a'] }, async () => {
          await jest.advanceTimersByTimeAsync(25_000);
          return { status: 200, stored: {} };
        });
        await expect(res).resolves.toMatchObject({ status: 200 });
        expect(beats).toHaveLength(2);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
