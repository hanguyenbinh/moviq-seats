import { NestFactory } from '@nestjs/core';
import { AppModule, ConsumerRegistry, JobRegistry } from '../../src/app.module';
import { PgEventRepository } from '../../src/events/infrastructure/pg-event.repository';
import { PgRegistrationRepository } from '../../src/events/infrastructure/pg-registration.repository';
import { User } from '../../src/identity/domain/user';
import { PgUserRepository } from '../../src/identity/infrastructure/pg-user.repository';
import { NO_HOOKS } from '../../src/shared/application/hooks';
import { RedisCache } from '../../src/shared/infrastructure/cache/cache.service';
import { MikroUnitOfWork } from '../../src/shared/infrastructure/db/mikro-unit-of-work';
import { OutboxRepository } from '../../src/shared/infrastructure/outbox/outbox.repository';
import { Relay } from '../../src/shared/infrastructure/outbox/relay';
import { Consumer } from '../../src/shared/application/outbox';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { TOKENS } from '../../src/shared/tokens';
import { startRelay, startScheduler } from '../../src/worker/runtime';
import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { ORM_WRITE } from '../../src/app.module';
import { IdempotencyRepository } from '../../src/shared/infrastructure/idempotency.repository';
import { createRedis } from '../../src/shared/infrastructure/cache/redis.client';
import { createTestApp, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertEvent, insertUser } from '../support/factories';
import { flush, testRedis } from '../support/redis';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Coverage review 2026-12-19: infrastructure paths no route of Phases 2–5 reaches yet (R§4, R§5, T037). */
describe('infrastructure (real Postgres + Redis)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ auth: 'jwt', relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    await flush();
  });

  it('happy: GET /api/health → 200 {status:"ok"} with both stores up (the real probe)', async () => {
    const res = await t.http().get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('happy: lockEvents([]) is a no-op; lockEvents and lockUserSet(share) lock existing rows in one tx', async () => {
    const u = await insertUser();
    const e = await insertEvent({ createdBy: u.id });
    const locked = await t.uow.write(async (tx) => {
      await tx.lockEvents([]);
      await tx.lockEvents([e.id, e.id]);
      return tx.lockUserSet([u.id, uuidv7()], 'share');
    });
    expect(locked.map((l) => l.id)).toEqual([u.id]);
  });

  it('negative: a second lockUserSet in the same tx is refused (one user batch per tx, R§4)', async () => {
    const u = await insertUser();
    await expect(
      t.uow.write(async (tx) => {
        await tx.lockUserSet([u.id], 'update');
        await tx.lockUserSet([u.id], 'update');
      }),
    ).rejects.toThrow('one user lock batch per tx');
  });

  it('happy/negative: heartbeat renews only the IN_PROGRESS claim of the same token', async () => {
    const u = await insertUser();
    const repo = new IdempotencyRepository(t.app.get<MikroORM>(ORM_WRITE));
    const now = Date.now();
    const claim = {
      userId: u.id,
      key: 'hb-1',
      method: 'POST',
      route: '/x',
      requestHash: 'h',
      leaseToken: uuidv7(),
      lockedUntil: new Date(now + 1000),
      expiresAt: new Date(now + 86_400_000),
    };
    expect(await repo.insert(claim)).toBe(true);
    const until = new Date(now + 60_000);
    expect(await repo.heartbeat(u.id, 'hb-1', claim.leaseToken, until)).toBe(true);
    expect((await repo.find(u.id, 'hb-1'))?.lockedUntil.getTime()).toBe(until.getTime());
    expect(await repo.heartbeat(u.id, 'hb-1', uuidv7(), until)).toBe(false);
  });

  it('edge: login email lookup treats % and _ as plain characters (no wildcard match)', async () => {
    await insertUser({ email: 'a_b%c@example.com', password: 'password-1' });
    const login = (email: string) => t.http().post('/api/auth/login').send({ email, password: 'password-1' });
    expect((await login('A_B%C@example.com')).status).toBe(200);
    expect((await login('axbyc@example.com')).status).toBe(401);
  });

  it('edge: a Redis client error event is swallowed (no unhandled error crashes the process)', async () => {
    const r = createRedis(t.config.redisUrl);
    try {
      expect(() => r.emit('error', new Error('ECONNRESET'))).not.toThrow();
    } finally {
      r.disconnect();
    }
  });

  describe('round 3 (coverage review)', () => {
    const PREFIX = 'seats:v1:';
    const epochNow = async () => Number((await testRedis().get(`${PREFIX}epoch`)) ?? 0);

    it('happy: the production wiring boots without test options (nodeEnv development); relay and scheduler start and stop with their defaults', async () => {
      const ctx = await NestFactory.createApplicationContext(AppModule.forRoot({ ...t.config, nodeEnv: 'development' }), { logger: false });
      try {
        expect(ctx.get(ConsumerRegistry).all().map((c) => c.name)).toEqual(['cache-invalidator', 'user-deletion', 'notifications']);
        expect(ctx.get(JobRegistry).jobsFor(() => 'boot').length).toBeGreaterThan(0);
        const relay = startRelay(ctx, 'boot-relay');
        const scheduler = await startScheduler(ctx, 'boot-scheduler');
        await sleep(50);
        await relay.stop();
        await scheduler.stop();
      } finally {
        await ctx.close();
      }
    });

    it('negative: findById of a missing row → null (users, events and registrations)', async () => {
      const scope = t.uow.read();
      expect(await new PgUserRepository().findById(scope, uuidv7())).toBeNull();
      expect(await new PgEventRepository().findById(scope, uuidv7())).toBeNull();
      expect(await new PgRegistrationRepository().findById(scope, uuidv7())).toBeNull();
    });

    it('negative: a non-unique DB error on user insert is rethrown as is (not EMAIL_TAKEN)', async () => {
      const bad = User.restore({
        ...User.create({ id: uuidv7(), name: 'X', email: `x-${uuidv7()}@example.com`, passwordHash: 'h', preferredLocale: null }).snapshot(),
        role: 'BOSS' as never,
      });
      const err = await t.uow.write((tx) => new PgUserRepository().insert(tx, bad)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: string }).code).not.toBe('EMAIL_TAKEN');
    });

    it('edge: an outbox message nobody subscribes to is stored as done at once, with no delivery', async () => {
      const repo = new OutboxRepository(() => [], t.app.get(TOKENS.clock));
      await t.uow.write((tx) =>
        repo.append(tx, { type: 'EventCreated', aggregateType: 'event', aggregateId: uuidv7(), data: {}, aggregateVersion: 1, correlationId: 'r' }),
      );
      const em = await testEm();
      const ev = await em.findOneOrFail(OutboxEventEntity, { aggregateType: 'event' }, { orderBy: { id: 'desc' } });
      expect(ev.doneAt).not.toBeNull();
      expect(ev.pendingDeliveries).toBe(0);
      expect(await em.count(OutboxDeliveryEntity, { outboxId: ev.id })).toBe(0);
    });

    it('validation: resetDelivery with a non-numeric outbox id → not-found without a query', async () => {
      expect(await t.outboxOps.resetDelivery('abc', 'cache-invalidator')).toBe('not-found');
    });

    it('edge: two retention runs at once delete each old event once (the loser finds no row)', async () => {
      const repo = new OutboxRepository(() => [], t.app.get(TOKENS.clock));
      for (let i = 0; i < 3; i++) {
        await t.uow.write((tx) =>
          repo.append(tx, { type: 'EventCreated', aggregateType: 'event', aggregateId: uuidv7(), data: {}, aggregateVersion: 1, correlationId: 'r' }),
        );
      }
      const later = new Date(Date.now() + 8 * 24 * 3600 * 1000);
      const [a, b] = await Promise.all([t.outboxOps.runRetention(later), t.outboxOps.runRetention(later)]);
      expect(a + b).toBe(3);
    });

    it('edge: the cache and the UoW also build with their default (silent) loggers', () => {
      expect(new RedisCache(t.redis, NO_HOOKS)).toBeInstanceOf(RedisCache);
      const orm = t.app.get<MikroORM>(ORM_WRITE);
      expect(new MikroUnitOfWork(orm, orm, NO_HOOKS, { deadlockRetries: 0 })).toBeInstanceOf(MikroUnitOfWork);
    });

    it('edge: a fresh refill below minVersion → read from the DB; the DB has no row → null', async () => {
      const load = jest
        .fn<Promise<{ v: number; data: string } | null>, []>()
        .mockResolvedValueOnce({ v: 1, data: 'old' })
        .mockResolvedValueOnce(null);
      expect(await t.cache.getOrLoad('gap:minv', 60_000, load, { minVersion: 5 })).toBeNull();
      expect(load).toHaveBeenCalledTimes(2);
    });

    describe('waiting for another refiller (lock held)', () => {
      const holdLock = (key: string) => testRedis().set(`${PREFIX}lock:${key}`, 'someone-else', 'PX', 2000);

      it.each([
        ['another epoch', (e: number) => ({ e: e + 1, floor: 0, v: 1, raisedAt: 0, data: 'x' })],
        ['a floor marker without v', (e: number) => ({ e, floor: 3, raisedAt: 0 })],
        ['v without data', (e: number) => ({ e, floor: 0, v: 2, raisedAt: 0 })],
        ['v below the floor', (e: number) => ({ e, floor: 9, v: 2, raisedAt: 0, data: 'x' })],
      ])('edge: the waiter ignores an envelope with %s and reads the DB after the wait', async (_n, make) => {
        const key = `gap:wait:${_n.replace(/ /g, '-')}`;
        await holdLock(key);
        await testRedis().set(PREFIX + key, JSON.stringify(make(await epochNow())));
        const load = jest.fn(async () => ({ v: 7, data: 'db' }));
        expect((await t.cache.getOrLoad(key, 60_000, load))?.data).toBe('db');
        expect(load).toHaveBeenCalledTimes(1);
      });

      it('happy: the other refiller writes a valid envelope while we wait → we serve it without a DB read', async () => {
        const key = 'gap:wait:ok';
        await holdLock(key);
        const e = await epochNow();
        await testRedis().set(PREFIX + key, JSON.stringify({ e, floor: 4, v: 2, raisedAt: 0, data: 'stale' }));
        setTimeout(() => void testRedis().set(PREFIX + key, JSON.stringify({ e, floor: 4, v: 4, raisedAt: 0, data: 'fresh' })), 60);
        const load = jest.fn(async () => ({ v: 9, data: 'db' }));
        expect(await t.cache.getOrLoad(key, 60_000, load, { allowStale: false })).toMatchObject({ v: 4, data: 'fresh' });
        expect(load).not.toHaveBeenCalled();
      });
    });
  });

  describe('round 3b (coverage review): relay guards and remaining DB paths', () => {
    const NAME = 'probe-gap';
    const append = async (n: number) => {
      const repo = new OutboxRepository(() => [NAME as never], t.app.get(TOKENS.clock));
      for (let i = 0; i < n; i++) {
        await t.uow.write((tx) =>
          repo.append(tx, { type: 'EventCreated', aggregateType: 'event', aggregateId: uuidv7(), data: {}, aggregateVersion: 1, correlationId: 'r' }),
        );
      }
    };
    const relayWith = (handle: Consumer['handle'], name = NAME) => {
      const consumer: Consumer = { name, deadRule: 'attempts', handle };
      const relay = new Relay(t.app.get<MikroORM>(ORM_WRITE), [consumer], NO_HOOKS, t.app.get(TOKENS.clock), {
        instance: 'gap',
        pollMs: 10,
        leaseMs: 60_000,
      });
      return { relay, consumer };
    };
    const deliveries = async () => (await testEm()).find(OutboxDeliveryEntity, { consumer: NAME }, { orderBy: { outboxId: 'asc' } });
    /** Another relay takes the lease of this delivery while the handler runs. */
    const stealLease = async (outboxId: string) =>
      (await testEm()).nativeUpdate(OutboxDeliveryEntity, { outboxId, consumer: NAME }, { leaseToken: uuidv7() });

    it('edge: the user-deletion consumer leases in batches of 20 (empty table → not full)', async () => {
      const { relay, consumer } = relayWith(async () => 'done', 'user-deletion');
      expect(await relay.tick(consumer)).toBe(false);
    });

    it('edge: stop() during a batch → the rest of the batch is released (lease cleared), not dispatched', async () => {
      await append(2);
      const seen: string[] = [];
      const box: { relay?: Relay } = {};
      const { relay, consumer } = relayWith(async (ev) => {
        seen.push(ev.outboxId);
        void box.relay!.stop();
        return 'done';
      });
      box.relay = relay;
      await relay.tick(consumer);
      expect(seen).toHaveLength(1);
      const [first, second] = await deliveries();
      expect(first.deliveredAt).not.toBeNull();
      expect(second.deliveredAt).toBeNull();
      expect(second.leaseToken).toBeNull();
    });

    it('edge: the lease was taken over during the dispatch → the late ack changes nothing', async () => {
      await append(1);
      const { relay, consumer } = relayWith(async (ev) => {
        await stealLease(ev.outboxId);
        return 'done';
      });
      await relay.tick(consumer);
      const [d] = await deliveries();
      expect(d.deliveredAt).toBeNull();
    });

    it('edge: the lease was taken over during a failing dispatch → the late failure changes nothing', async () => {
      await append(1);
      const { relay, consumer } = relayWith(async (ev) => {
        await stealLease(ev.outboxId);
        throw new Error('boom');
      });
      await relay.tick(consumer);
      const [d] = await deliveries();
      expect(d.attempts).toBe(0);
      expect(d.lastError).toBeNull();
    });

    it('negative: two inserts with the same email (the pre-check raced) → EMAIL_TAKEN from the unique index', async () => {
      const email = `race-${uuidv7()}@example.com`;
      const mk = () => User.create({ id: uuidv7(), name: 'R', email, passwordHash: 'h', preferredLocale: null });
      await t.uow.write((tx) => new PgUserRepository().insert(tx, mk()));
      await expect(t.uow.write((tx) => new PgUserRepository().insert(tx, mk()))).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
    });

    it('edge: retention keeps an old done event that still has a dead delivery (CT-23)', async () => {
      await append(1);
      const em = await testEm();
      const [d] = await deliveries();
      await em.nativeUpdate(OutboxDeliveryEntity, { outboxId: d.outboxId, consumer: NAME }, { deadAt: new Date() });
      await em.nativeUpdate(OutboxEventEntity, { id: d.outboxId }, { doneAt: new Date(), pendingDeliveries: 0 });
      expect(await t.outboxOps.runRetention(new Date(Date.now() + 8 * 24 * 3600 * 1000))).toBe(0);
      expect(await (await testEm()).count(OutboxEventEntity, { id: d.outboxId })).toBe(1);
    });
  });
});
