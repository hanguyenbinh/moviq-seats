import { EntityClass } from '@mikro-orm/core';
import { MikroORM } from '@mikro-orm/postgresql';
import {
  DynamicModule,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  Provider,
  Type,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, ModuleRef } from '@nestjs/core';
import Redis from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from './config';
import { AdminModule } from './admin/admin.module';
import { PromotionSweeperJob } from './events/application/promotion-sweeper.job';
import { EventsModule } from './events/events.module';
import { IdentityModule } from './identity/identity.module';
import { NotificationsModule } from './notifications/notifications.module';
import { NotifyConsumer } from './notifications/application/notify.consumer';
import { UserDeletionConsumer } from './identity/application/user-deletion.consumer';
import { JwtAuthenticator } from './identity/infrastructure/jwt-authenticator';
import { CachePort } from './shared/application/cache';
import { Clock } from './shared/application/clock';
import { CommandRunner } from './shared/application/command-runner';
import { Hooks } from './shared/application/hooks';
import { IdGenerator } from './shared/application/id-generator';
import { Job } from './shared/application/job';
import { Consumer, OutboxOps } from './shared/application/outbox';
import { RATE_STORE } from './shared/application/rate-store';
import { subscriptionTable } from './shared/application/subscriptions';
import { UnitOfWork } from './shared/application/unit-of-work';
import { CacheInvalidatorConsumer } from './shared/infrastructure/cache/cache-invalidator.consumer';
import { RedisCache } from './shared/infrastructure/cache/cache.service';
import { createRedis } from './shared/infrastructure/cache/redis.client';
import { ormOptions } from './shared/infrastructure/db/mikro-orm.config';
import { MikroUnitOfWork } from './shared/infrastructure/db/mikro-unit-of-work';
import { EventAdmission } from './shared/infrastructure/event-admission';
import { IdempotencyRepository } from './shared/infrastructure/idempotency.repository';
import { IdempotencyCleanupJob, NotificationRetentionJob, OutboxRetentionJob } from './shared/infrastructure/jobs/builtin-jobs';
import { OutboxOpsRepository, OutboxRepository } from './shared/infrastructure/outbox/outbox.repository';
import { RedisRateStore } from './shared/infrastructure/rate-limit/redis-store';
import { SystemClock } from './shared/infrastructure/system-clock';
import { createHooks } from './shared/infrastructure/test-hooks';
import { Uuid7Generator } from './shared/infrastructure/uuid7';
import { DbStats, TOKENS } from './shared/tokens';
import { JwtAuthGuard, MustChangePasswordGuard } from './shared/web/auth.guards';
import { CacheControlInterceptor } from './shared/web/cache-control.interceptor';
import { HEALTH_PROBE, HealthController } from './shared/web/health.controller';
import { IpThrottleGuard, RATE_LIMITS } from './shared/web/rate-limit/ip-throttle.guard';
import { ExportSlot } from './shared/web/rate-limit/export-slot';
import { limitsFor } from './shared/web/rate-limit/profiles';
import { UserThrottleGuard } from './shared/web/rate-limit/user-throttle.guard';
import { loggerParams } from './shared/web/request-context';
import { FaultInterceptor, TestFaultsController } from './shared/web/test-faults';
import { AdminGuard } from './shared/web/roles';

export interface AppModuleOptions {
  /** Replaces the JWT authenticator (tests: header `x-test-user`). */
  authenticator?: Type<unknown>;
  /** Extra modules (tests: ProbeModule). */
  extraModules?: Array<Type<unknown> | DynamicModule>;
  /** Extra entities known to the app's ORM (tests: the probe table). */
  extraEntities?: EntityClass<unknown>[];
  /** Extra consumers and their subscriptions by outbox type (tests: probe consumers). */
  extraConsumers?: (get: <T>(token: Type<T>) => T) => Consumer[];
  extraSubscriptions?: Record<string, string[]>;
  /** Extra scheduled jobs (tests: probe-job); `instance` is the scheduler's name. */
  extraJobs?: (get: <T>(token: Type<T>) => T, instance: () => string) => Job[];
}

export const ORM_WRITE = Symbol('OrmWrite');
export const ORM_READ = Symbol('OrmRead');
const OPTIONS = Symbol('AppModuleOptions');

/** Consumers, resolved lazily so test modules' providers exist first. */
@Injectable()
export class ConsumerRegistry {
  constructor(
    private readonly ref: ModuleRef,
    @Inject(OPTIONS) private readonly options: AppModuleOptions,
    @Inject(TOKENS.cache) private readonly cache: CachePort,
  ) {}

  all(): Consumer[] {
    const get = <T>(t: Type<T>): T => this.ref.get(t, { strict: false });
    return [new CacheInvalidatorConsumer(this.cache), get(UserDeletionConsumer), get(NotifyConsumer), ...(this.options.extraConsumers?.(get) ?? [])];
  }
}

/** Scheduled jobs of R§7; later stories add theirs here. */
@Injectable()
export class JobRegistry {
  constructor(
    private readonly ref: ModuleRef,
    @Inject(OPTIONS) private readonly options: AppModuleOptions,
    @Inject(ORM_WRITE) private readonly orm: MikroORM,
    @Inject(TOKENS.clock) private readonly clock: Clock,
    @Inject(TOKENS.outboxOps) private readonly ops: OutboxOps,
  ) {}

  jobsFor(instance: () => string): Job[] {
    const get = <T>(t: Type<T>): T => this.ref.get(t, { strict: false });
    return [
      new IdempotencyCleanupJob(this.orm, this.clock),
      new OutboxRetentionJob(this.ops),
      new NotificationRetentionJob(this.orm, this.clock),
      get(PromotionSweeperJob),
      ...(this.options.extraJobs?.(get, instance) ?? []),
    ];
  }
}

/** Closes the ORMs and Redis on shutdown. */
@Injectable()
class InfraLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(ORM_WRITE) private readonly write: MikroORM,
    @Inject(ORM_READ) private readonly read: MikroORM,
    @Inject(TOKENS.redis) private readonly redis: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.write.close(true);
    await this.read.close(true);
    this.redis.disconnect();
  }
}

const logger = new Logger('Seats');
const warn = (obj: object, msg: string) => logger.warn({ ...obj, msg });

export class AppModule {
  static forRoot(config: AppConfig, options: AppModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      { provide: OPTIONS, useValue: options },
      { provide: TOKENS.config, useValue: config },
      { provide: TOKENS.dbStats, useValue: { deadlockRetries: 0 } satisfies DbStats },
      { provide: TOKENS.hooksController, useFactory: () => createHooks(config.nodeEnv === 'test') },
      { provide: TOKENS.hooks, useExisting: TOKENS.hooksController },
      { provide: TOKENS.clock, useClass: SystemClock },
      { provide: TOKENS.ids, useClass: Uuid7Generator },
      {
        provide: ORM_WRITE,
        useFactory: () =>
          MikroORM.init(
            ormOptions(config.databaseUrl, {
              pool: 'write',
              size: config.writePoolSize,
              lockTimeoutMs: config.lockTimeoutMs,
              statementTimeoutMs: config.statementTimeoutMs,
              idleInTxTimeoutMs: 20000,
              extraEntities: options.extraEntities,
            }),
          ),
      },
      {
        provide: ORM_READ,
        useFactory: () =>
          MikroORM.init(
            ormOptions(config.databaseUrl, {
              pool: 'read',
              size: config.readPoolSize,
              statementTimeoutMs: config.statementTimeoutMs,
              // CSV exports hold a snapshot while the client reads: no idle-in-transaction timeout on this pool (R§13).
              idleInTxTimeoutMs: 0,
              extraEntities: options.extraEntities,
            }),
          ),
      },
      {
        provide: TOKENS.uow,
        useFactory: (w: MikroORM, r: MikroORM, hooks: Hooks, stats: DbStats) => new MikroUnitOfWork(w, r, hooks, stats, { warn }),
        inject: [ORM_WRITE, ORM_READ, TOKENS.hooks, TOKENS.dbStats],
      },
      { provide: TOKENS.redis, useFactory: () => createRedis(config.redisUrl, (e) => warn({ err: e }, 'epoch INCR failed')) },
      {
        provide: TOKENS.cache,
        useFactory: (redis: Redis, hooks: Hooks) => new RedisCache(redis, hooks, { warn }),
        inject: [TOKENS.redis, TOKENS.hooks],
      },
      { provide: RATE_STORE, useFactory: (redis: Redis) => new RedisRateStore(redis), inject: [TOKENS.redis] },
      { provide: RATE_LIMITS, useValue: limitsFor(config.rateLimitProfile) },
      ExportSlot,
      {
        provide: TOKENS.outbox,
        useFactory: (clock: Clock) => new OutboxRepository(subscriptionTable(options.extraSubscriptions), clock),
        inject: [TOKENS.clock],
      },
      {
        provide: TOKENS.outboxOps,
        useFactory: (orm: MikroORM, clock: Clock) => new OutboxOpsRepository(orm, clock),
        inject: [ORM_WRITE, TOKENS.clock],
      },
      {
        provide: TOKENS.admission,
        useFactory: () => new EventAdmission(config.admissionHolders, config.admissionWaitMs),
      },
      {
        provide: TOKENS.commandRunner,
        useFactory: (uow: UnitOfWork, orm: MikroORM, admission: EventAdmission, hooks: Hooks, clock: Clock, ids: IdGenerator) =>
          new CommandRunner(uow, new IdempotencyRepository(orm), admission, hooks, clock, ids, {
            hmacSecret: config.idempotencyHmacSecret,
            leaseMs: config.idempotencyLeaseMs,
            heartbeatMs: config.idempotencyHeartbeatMs,
          }),
        inject: [TOKENS.uow, ORM_WRITE, TOKENS.admission, TOKENS.hooks, TOKENS.clock, TOKENS.ids],
      },
      options.authenticator
        ? { provide: TOKENS.authenticator, useClass: options.authenticator }
        : {
            provide: TOKENS.authenticator,
            useFactory: (cache: CachePort, uow: UnitOfWork) => new JwtAuthenticator(config.jwtSecret, cache, uow),
            inject: [TOKENS.cache, TOKENS.uow],
          },
      {
        provide: HEALTH_PROBE,
        useFactory: (orm: MikroORM, redis: Redis) => ({
          ok: async () => (await orm.isConnected()) && (await redis.ping()) === 'PONG',
        }),
        inject: [ORM_WRITE, TOKENS.redis],
      },
      ConsumerRegistry,
      JobRegistry,
      InfraLifecycle,
      // Pipeline order of R§3: IP limit → auth → password change → user limit → admin.
      { provide: APP_GUARD, useClass: IpThrottleGuard },
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: MustChangePasswordGuard },
      { provide: APP_GUARD, useClass: UserThrottleGuard },
      { provide: APP_GUARD, useClass: AdminGuard },
      { provide: APP_INTERCEPTOR, useClass: CacheControlInterceptor },
      // e2e only (T011): drops the connection after a commit when a test armed the route.
      ...(config.nodeEnv === 'e2e' ? [{ provide: APP_INTERCEPTOR, useClass: FaultInterceptor }] : []),
    ];
    const exported = [
      ...Object.values(TOKENS).filter((t) => t !== TOKENS.consumers && t !== TOKENS.jobs && t !== TOKENS.extraSubscriptions),
      ORM_WRITE,
      ORM_READ,
      RATE_STORE,
      RATE_LIMITS,
      ExportSlot,
      ConsumerRegistry,
      JobRegistry,
    ].filter((t) => t !== TOKENS.passwordHasher && t !== TOKENS.tokenIssuer);
    return {
      module: AppModule,
      global: true,
      imports: [
        LoggerModule.forRoot(loggerParams(config.nodeEnv === 'test' ? 'silent' : 'info')),
        IdentityModule,
        EventsModule,
        NotificationsModule,
        AdminModule,
        ...(options.extraModules ?? []),
      ],
      controllers: [HealthController, ...(config.nodeEnv === 'e2e' ? [TestFaultsController] : [])],
      providers,
      exports: exported,
    };
  }
}
