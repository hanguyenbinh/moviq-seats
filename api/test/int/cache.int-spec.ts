import { v7 as uuidv7 } from 'uuid';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { signToken } from '../support/auth';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { flush, pause, restoreMaxMemory, setMaxMemory, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PREFIX = 'seats:v1:';

interface Envelope {
  e: number;
  floor: number;
  v?: number;
  raisedAt: number;
  data?: unknown;
}

/** T019: cache-aside with floors, epoch, single-flight and breaker (R§9). Port keys have no prefix. */
describe('cache (R§9)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => {
    await restoreMaxMemory();
    await t?.close();
  });
  beforeEach(async () => {
    t.hooks.reset();
    await restoreMaxMemory();
    await resetDb();
    await flush();
  });

  const envelope = async (key: string): Promise<Envelope | null> => {
    const raw = await testRedis().get(PREFIX + key);
    return raw ? (JSON.parse(raw) as Envelope) : null;
  };
  const epoch = async () => Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0);
  const loader = (v: number, delayMs = 0) => {
    const fn = jest.fn(async () => {
      if (delayMs) await sleep(delayMs);
      return { v, data: { v } };
    });
    return fn;
  };
  const key = () => `event:${uuidv7()}`;

  it('happy: miss → DB → refill {e, floor, v, raisedAt, data}', async () => {
    const k = key();
    const load = loader(1);
    expect(await t.cache.getOrLoad(k, 60000, load)).toEqual({ v: 1, data: { v: 1 }, stale: false });
    expect(load).toHaveBeenCalledTimes(1);
    const env = await envelope(k);
    expect(env).toMatchObject({ e: await epoch(), v: 1, data: { v: 1 } });
    expect(env!.floor).toBeLessThanOrEqual(1);
    expect(await t.cache.getOrLoad(k, 60000, load)).toMatchObject({ v: 1, stale: false });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('happy: raise_floor(N) sets floor and keeps data', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    await t.cache.raiseFloor(k, 2);
    expect(await envelope(k)).toMatchObject({ floor: 2, v: 1, data: { v: 1 } });
  });

  it('edge: v < floor within 2 s → stale data with its own v, one refill', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    await t.cache.raiseFloor(k, 2);
    const load = loader(2, 100);
    const [a, b] = await Promise.all([t.cache.getOrLoad(k, 60000, load), t.cache.getOrLoad(k, 60000, load)]);
    expect(a).toEqual({ v: 1, data: { v: 1 }, stale: true });
    expect(b).toEqual({ v: 1, data: { v: 1 }, stale: true });
    await sleep(300);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await envelope(k)).toMatchObject({ v: 2, floor: 2 });
  });

  it('edge: v < floor after 2 s → the reader gets the DB value', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    await t.cache.raiseFloor(k, 2);
    await sleep(2100);
    expect(await t.cache.getOrLoad(k, 60000, loader(2))).toEqual({ v: 2, data: { v: 2 }, stale: false });
  }, 10000);

  it('validation: minVersion never accepts v < N', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    const res = await t.cache.getOrLoad(k, 60000, loader(2), { minVersion: 2 });
    expect(res!.v).toBeGreaterThanOrEqual(2);
    expect(res!.stale).toBe(false);
  });

  it('edge: reader paused between DB read and refill while a write commits → refill refused (CT-21)', async () => {
    const k = key();
    const p = t.hooks.pause('afterDbReadBeforeRefill');
    const reading = t.cache.getOrLoad(k, 60000, loader(1));
    await p.reached;
    await t.cache.raiseFloor(k, 2);
    p.release();
    await reading;
    const env = await envelope(k);
    expect(env?.floor).toBe(2);
    expect(env?.v === undefined || env.v >= 2).toBe(true);
  });

  it('edge: app client reconnect → epoch INCR → old entries are misses (CT-22)', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    const before = await epoch();
    // ioredis rejects connect() until the old connection has ended.
    const ended = new Promise<void>((r) => t.redis.once('end', () => r()));
    t.redis.disconnect();
    if (t.redis.status !== 'end') await ended;
    await t.redis.connect();
    await sleep(100);
    expect(await epoch()).toBeGreaterThan(before);
    const load = loader(1);
    await t.cache.getOrLoad(k, 60000, load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('negative: Redis maxmemory exhausted → raise_floor fails → DEL is used', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    await setMaxMemory(1);
    await t.cache.raiseFloor(k, 2);
    await restoreMaxMemory();
    expect(await envelope(k)).toBeNull();
  });

  it('negative: the breaker opens after 5 timeouts of 50 ms → reads go to the DB', async () => {
    const k = key();
    await pause(1500);
    const load = loader(1);
    const started = Date.now();
    for (let i = 0; i < 7; i++) expect(await t.cache.getOrLoad(k, 60000, load)).toMatchObject({ v: 1 });
    expect(load).toHaveBeenCalledTimes(7);
    expect(Date.now() - started).toBeLessThan(1000);
    await sleep(5100); // half-open after 5 s (research.md:244), so later cases start with a closed breaker
  }, 15000);

  it('edge: single-flight — parallel misses load once; a lock held by another owner is never released', async () => {
    const k = key();
    const load = loader(1, 100);
    await Promise.all(Array.from({ length: 5 }, () => t.cache.getOrLoad(k, 60000, load)));
    expect(load).toHaveBeenCalledTimes(1);
    const k2 = key();
    await testRedis().set(`${PREFIX}lock:${k2}`, 'someone-else', 'PX', 2000);
    expect(await t.cache.getOrLoad(k2, 60000, loader(1))).toMatchObject({ v: 1 });
    expect(await testRedis().get(`${PREFIX}lock:${k2}`)).toBe('someone-else');
  });

  it('negative: user:{id}:auth is never served stale (disabled user → 401 right after the floor rises)', async () => {
    const u = await insertUser();
    const auth = `Bearer ${signToken({ id: u.id, role: u.role, tokenVersion: u.tokenVersion })}`;
    const call = () => t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', auth).set('Idempotency-Key', ik());
    expect((await call()).status).toBe(201);
    const em = await testEm();
    const row = await em.findOneOrFail(UserEntity, u.id);
    row.status = 'DISABLED';
    row.tokenVersion += 1;
    row.version += 1;
    await em.flush();
    await t.cache.raiseFloor(`user:${u.id}:auth`, row.version);
    expect((await call()).status).toBe(401);
  });

  it('edge: a token tv above the cached tokenVersion → DB re-read → 200', async () => {
    const u = await insertUser();
    const t1 = `Bearer ${signToken({ id: u.id, role: u.role, tokenVersion: 1 })}`;
    expect((await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', t1).set('Idempotency-Key', ik())).status).toBe(201);
    const em = await testEm();
    await em.nativeUpdate(UserEntity, { id: u.id }, { tokenVersion: 2 });
    const t2 = `Bearer ${signToken({ id: u.id, role: u.role, tokenVersion: 2 })}`;
    expect((await t.http().post(`/api/test/probe/${uuidv7()}`).set('Authorization', t2).set('Idempotency-Key', ik())).status).toBe(201);
  });

  it('edge: raise_floor on an absent key writes a floor-only envelope; a slow reader cannot refill older data', async () => {
    const k = key();
    await t.cache.raiseFloor(k, 3);
    expect(await envelope(k)).toMatchObject({ floor: 3 });
    expect((await envelope(k))!.data).toBeUndefined();
    await t.cache.getOrLoad(k, 60000, loader(2));
    const env = await envelope(k);
    expect(env?.v === undefined || env.v >= 3).toBe(true);
  });

  it('edge: a refill started under an older epoch is refused', async () => {
    const k = key();
    const p = t.hooks.pause('afterDbReadBeforeRefill');
    const reading = t.cache.getOrLoad(k, 60000, loader(1));
    await p.reached;
    await testRedis().incr(`${PREFIX}epoch`);
    p.release();
    await reading;
    expect((await envelope(k))?.data).toBeUndefined();
  });

  it('edge: raise_floor and DEL both failing → epoch INCR on the next successful call', async () => {
    const k = key();
    await t.cache.getOrLoad(k, 60000, loader(1));
    const before = await epoch();
    await pause(400);
    await t.cache.raiseFloor(k, 2);
    await sleep(500);
    await t.cache.getOrLoad(key(), 60000, loader(1));
    expect(await epoch()).toBeGreaterThan(before);
    const load = loader(2);
    expect(await t.cache.getOrLoad(k, 60000, load)).toMatchObject({ v: 2 });
  }, 10000);
});
