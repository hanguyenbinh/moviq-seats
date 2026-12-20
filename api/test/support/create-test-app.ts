import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import TestAgent from 'supertest/lib/agent';
import { OutboxDeliveryEntity } from '../../src/shared/infrastructure/persistence/outbox-delivery.entity';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AppConfig, loadConfig, RateLimitProfile } from '../../src/config';
import { CachePort } from '../../src/shared/application/cache';
import { OutboxOps } from '../../src/shared/application/outbox';
import { UnitOfWork } from '../../src/shared/application/unit-of-work';
import { HooksController } from '../../src/shared/infrastructure/test-hooks';
import { DbStats, TOKENS } from '../../src/shared/tokens';
import { RelayHandle, SchedulerHandle, SchedulerOptions, startRelay, startScheduler } from '../../src/worker/runtime';
import { HeaderAuthenticator } from './auth';
import { testEm } from './db';
import { TEST_DATABASE_URL, TEST_HMAC_SECRET, TEST_JWT_SECRET, TEST_REDIS_URL } from './env';
import {
  PROBE_SUBSCRIPTIONS,
  ProbeConsumer,
  ProbeControl,
  ProbeJob,
  ProbeLongConsumer,
  ProbeModule,
} from './probe.module';
import { TestProbeEntity } from './probe/test-probe.entity';

export interface TestAppOptions {
  relay?: boolean;
  scheduler?: boolean;
  auth?: 'header' | 'jwt';
  rateLimitProfile?: RateLimitProfile;
  config?: Partial<AppConfig>;
}

export interface TestApp {
  app: INestApplication;
  config: AppConfig;
  http(): TestAgent;
  hooks: HooksController;
  probe: ProbeControl;
  probeLong: ProbeLongConsumer;
  uow: UnitOfWork;
  cache: CachePort;
  outboxOps: OutboxOps;
  /** The app's own Redis client (disconnect / reconnect to simulate outages). */
  redis: Redis;
  db: DbStats;
  startRelay(instance: string): RelayHandle;
  startScheduler(instance: string, opts?: SchedulerOptions): Promise<SchedulerHandle>;
  /** Waits until no delivery is pending except dead ones and ones in backoff. */
  drain(timeoutMs?: number): Promise<void>;
  /** Moves a delivery close to its dead-letter limit. */
  fastForward(outboxId: string, consumer: string, o: { attempts?: number; firstFailedAt?: Date }): Promise<void>;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Boots the real app (T010): real Postgres and Redis of docker-compose.test.yml, fast loops, short timeouts. */
export async function createTestApp(o: TestAppOptions = {}): Promise<TestApp> {
  const config = loadConfig(
    {
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: TEST_REDIS_URL,
      JWT_SECRET: TEST_JWT_SECRET,
      IDEMPOTENCY_HMAC_SECRET: TEST_HMAC_SECRET,
      RATE_LIMIT_PROFILE: o.rateLimitProfile ?? 'test',
      LOCK_TIMEOUT_MS: '1000',
      ADMISSION_WAIT_MS: '2000',
      IDEMPOTENCY_LEASE_MS: '3000',
      IDEMPOTENCY_HEARTBEAT_MS: '1000',
      RELAY_POLL_MS: '50',
      RELAY_LEASE_MS: '2000',
      SCHEDULER_TICK_MS: '200',
    },
    o.config,
  );
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.forRoot(config, {
        authenticator: (o.auth ?? 'header') === 'header' ? HeaderAuthenticator : undefined,
        extraModules: [ProbeModule],
        extraEntities: [TestProbeEntity],
        extraConsumers: (get) => [get(ProbeConsumer), get(ProbeLongConsumer)],
        extraSubscriptions: PROBE_SUBSCRIPTIONS,
        extraJobs: (get, instance) => [new ProbeJob(get(ProbeControl), instance)],
      }),
    ],
  }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
  configureApp(app);
  await app.init();

  const relays: RelayHandle[] = [];
  const schedulers: SchedulerHandle[] = [];
  if (o.relay ?? true) relays.push(startRelay(app, 'relay-default', 50));
  if (o.scheduler ?? true) schedulers.push(await startScheduler(app, 'scheduler-default', { tickMs: 200 }));

  const get = <T>(token: symbol | Type<T>): T => app.get<T>(token as never);

  const testApp: TestApp = {
    app,
    config,
    http: () => request(app.getHttpServer()),
    hooks: get<HooksController>(TOKENS.hooksController),
    probe: get(ProbeControl),
    probeLong: get(ProbeLongConsumer),
    uow: get<UnitOfWork>(TOKENS.uow),
    cache: get<CachePort>(TOKENS.cache),
    outboxOps: get<OutboxOps>(TOKENS.outboxOps),
    redis: get<Redis>(TOKENS.redis),
    db: get<DbStats>(TOKENS.dbStats),
    startRelay(instance) {
      const h = startRelay(app, instance, 50);
      relays.push(h);
      return h;
    },
    async startScheduler(instance, opts = {}) {
      const h = await startScheduler(app, instance, { tickMs: 200, ...opts });
      schedulers.push(h);
      return h;
    },
    async drain(timeoutMs = 10000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const em = await testEm();
        const pending = await em.count(OutboxDeliveryEntity, {
          deliveredAt: null,
          deadAt: null,
          // due now, or leased by a relay (a lease pushes available_at forward; backoff clears lease_token)
          $or: [{ availableAt: { $lte: new Date() } }, { leaseToken: { $ne: null } }],
        });
        if (pending === 0) return;
        if (Date.now() > deadline) throw new Error(`drain: ${pending} deliveries still pending`);
        await sleep(25);
      }
    },
    async fastForward(outboxId, consumer, f) {
      const em = await testEm();
      await em.nativeUpdate(
        OutboxDeliveryEntity,
        { outboxId, consumer },
        { ...(f.attempts !== undefined ? { attempts: f.attempts } : {}), ...(f.firstFailedAt ? { firstFailedAt: f.firstFailedAt } : {}), availableAt: new Date() },
      );
    },
    async close() {
      for (const h of [...relays, ...schedulers]) await h.stop();
      testApp.hooks.reset();
      await app.close();
    },
  };
  return testApp;
}

/** Valid idempotency key per call. */
export const ik = (): string => `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
