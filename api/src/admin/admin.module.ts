import { Logger, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { CachePort } from '../shared/application/cache';
import { Clock } from '../shared/application/clock';
import { Hooks } from '../shared/application/hooks';
import { IdGenerator } from '../shared/application/id-generator';
import { OutboxOps, OutboxWriter } from '../shared/application/outbox';
import { BulkCommandRunnerPort } from '../shared/application/command-runner';
import { UnitOfWork } from '../shared/application/unit-of-work';
import { TOKENS } from '../shared/tokens';
import { CreateEventUseCase } from '../events/application/create-event.use-case';
import { EventRepository } from '../events/application/event.repository';
import { FreeSeatService } from '../events/application/free-seat.service';
import { PromoteService } from '../events/application/promote.service';
import { RegistrationRepository } from '../events/application/registration.repository';
import { EventsModule } from '../events/events.module';
import { EVENTS, REGISTRATIONS } from '../events/web/events.controller';
import { AuthCache } from '../identity/application/auth-cache';
import { PasswordHasher } from '../identity/application/password-hasher';
import { UserDeletionConsumer } from '../identity/application/user-deletion.consumer';
import { UserRepository } from '../identity/application/user.repository';
import { RedisAuthCache } from '../identity/infrastructure/auth-cache';
import { BcryptHasher } from '../identity/infrastructure/bcrypt-hasher';
import { PgUserRepository } from '../identity/infrastructure/pg-user.repository';
import { Audit, AuditRepository } from './application/audit';
import { BulkRunner } from './application/bulk-runner';
import { ADMIN_EVENT_READS, AdminEventReads } from './application/event-reads';
import { AddRegistrationUseCase } from './application/events/add-registration.use-case';
import { AdminCreateEventUseCase } from './application/events/admin-create-event.use-case';
import { BulkCancelEventsUseCase } from './application/events/bulk-cancel-events.use-case';
import { BulkRemoveRegistrationsUseCase } from './application/events/bulk-remove-registrations.use-case';
import { CancelEventUseCase } from './application/events/cancel-event.use-case';
import { RemoveRegistrationUseCase } from './application/events/remove-registration.use-case';
import { UpdateEventUseCase } from './application/events/update-event.use-case';
import { AdminGetEventQuery } from './application/queries/get-event.query';
import { ListEventRegistrationsQuery } from './application/queries/list-event-registrations.query';
import { AdminListEventsQuery } from './application/queries/list-events.query';
import { ListPromotionsQuery } from './application/queries/list-promotions.query';
import { GetUserQuery } from './application/queries/get-user.query';
import { ListUserRegistrationsQuery } from './application/queries/list-user-registrations.query';
import { ListUsersQuery } from './application/queries/list-users.query';
import { OPS_READS, OpsReads, OUTBOX_CONSUMERS, REDIS_MEMORY, RedisMemoryPort } from './application/ops-reads';
import { DashboardQuery } from './application/queries/dashboard.query';
import { HealthQuery } from './application/queries/health.query';
import { ListAuditQuery } from './application/queries/list-audit.query';
import { ListDeliveriesQuery } from './application/queries/list-deliveries.query';
import { RetryDeliveryUseCase } from './application/retry-delivery.use-case';
import { USER_READS, UserReads } from './application/user-reads';
import { BulkUsersUseCase } from './application/users/bulk-users.use-case';
import { CreateUserUseCase } from './application/users/create-user.use-case';
import { DeleteUserUseCase } from './application/users/delete-user.use-case';
import { DisableUserUseCase } from './application/users/disable-user.use-case';
import { EnableUserUseCase } from './application/users/enable-user.use-case';
import { ResetPasswordUseCase } from './application/users/reset-password.use-case';
import { UpdateUserUseCase } from './application/users/update-user.use-case';
import { CsvExport } from './infrastructure/csv-export';
import { PgAdminEventReads } from './infrastructure/pg-admin-event-reads';
import { PgAuditRepository } from './infrastructure/pg-audit.repository';
import { PgOpsReads } from './infrastructure/pg-ops-reads';
import { PgUserReads } from './infrastructure/pg-user-reads';
import { RedisMemory } from './infrastructure/redis-memory';
import { AuditController } from './web/audit.controller';
import { DashboardController } from './web/dashboard.controller';
import { AdminHealthController } from './web/health.controller';
import { OutboxController } from './web/outbox.controller';
import { AdminEventsController } from './web/events.controller';
import { AdminRegistrationsController } from './web/registrations.controller';
import { CSV_EXPORT, UsersController } from './web/users.controller';

const USERS = Symbol('AdminUserRepository');
const AUDIT_REPO = Symbol('AuditRepository');
const AUTH_CACHE = Symbol('AdminAuthCache');
const HASHER = Symbol('AdminPasswordHasher');

/** R§13 export limits: 120 s deadline, batches of 1,000, 50,000 rows. */
const CSV_SETTINGS = { deadlineMs: 120_000, batch: 1000, maxRows: 50_000 } as const;
const csvLogger = new Logger('CsvExport');

/**
 * US11 wiring (T096): admin console. `AdminGuard` is global (AppModule); each controller opts in with `@AdminOnly()`.
 * Shared ports come from the global AppModule.
 */
@Module({
  imports: [EventsModule],
  controllers: [
    UsersController,
    AdminEventsController,
    AdminRegistrationsController,
    DashboardController,
    OutboxController,
    AuditController,
    AdminHealthController,
  ],
  providers: [
    { provide: USERS, useClass: PgUserRepository },
    { provide: USER_READS, useClass: PgUserReads },
    { provide: AUDIT_REPO, useClass: PgAuditRepository },
    { provide: HASHER, useFactory: () => new BcryptHasher() },
    { provide: AUTH_CACHE, useFactory: (c: CachePort) => new RedisAuthCache(c), inject: [TOKENS.cache] },
    {
      provide: Audit,
      useFactory: (r: AuditRepository, ids: IdGenerator, hooks: Hooks) => new Audit(r, ids, hooks),
      inject: [AUDIT_REPO, TOKENS.ids, TOKENS.hooks],
    },
    { provide: BulkRunner, useFactory: (r: BulkCommandRunnerPort) => new BulkRunner(r), inject: [TOKENS.commandRunner] },
    {
      provide: CreateUserUseCase,
      useFactory: (u: UserRepository, h: PasswordHasher, a: Audit, ids: IdGenerator) => new CreateUserUseCase(u, h, a, ids),
      inject: [USERS, HASHER, Audit, TOKENS.ids],
    },
    {
      provide: UpdateUserUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, o: OutboxWriter, a: Audit, c: AuthCache) => new UpdateUserUseCase(uow, u, o, a, c),
      inject: [TOKENS.uow, USERS, TOKENS.outbox, Audit, AUTH_CACHE],
    },
    {
      provide: DisableUserUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, o: OutboxWriter, a: Audit, c: AuthCache) => new DisableUserUseCase(uow, u, o, a, c),
      inject: [TOKENS.uow, USERS, TOKENS.outbox, Audit, AUTH_CACHE],
    },
    {
      provide: EnableUserUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, o: OutboxWriter, a: Audit, c: AuthCache) => new EnableUserUseCase(uow, u, o, a, c),
      inject: [TOKENS.uow, USERS, TOKENS.outbox, Audit, AUTH_CACHE],
    },
    {
      provide: ResetPasswordUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, h: PasswordHasher, o: OutboxWriter, a: Audit, c: AuthCache) =>
        new ResetPasswordUseCase(uow, u, h, o, a, c),
      inject: [TOKENS.uow, USERS, HASHER, TOKENS.outbox, Audit, AUTH_CACHE],
    },
    {
      provide: DeleteUserUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, o: OutboxWriter, a: Audit, c: AuthCache, ids: IdGenerator, clock: Clock) =>
        new DeleteUserUseCase(uow, u, o, a, c, ids, clock),
      inject: [TOKENS.uow, USERS, TOKENS.outbox, Audit, AUTH_CACHE, TOKENS.ids, TOKENS.clock],
    },
    {
      provide: BulkUsersUseCase,
      useFactory: (d: DisableUserUseCase, e: EnableUserUseCase, r: DeleteUserUseCase) => new BulkUsersUseCase(d, e, r),
      inject: [DisableUserUseCase, EnableUserUseCase, DeleteUserUseCase],
    },
    {
      provide: ListUsersQuery,
      useFactory: (uow: UnitOfWork, r: UserReads) => new ListUsersQuery(uow, r),
      inject: [TOKENS.uow, USER_READS],
    },
    { provide: GetUserQuery, useFactory: (uow: UnitOfWork, r: UserReads) => new GetUserQuery(uow, r), inject: [TOKENS.uow, USER_READS] },
    {
      provide: ListUserRegistrationsQuery,
      useFactory: (uow: UnitOfWork, r: UserReads) => new ListUserRegistrationsQuery(uow, r),
      inject: [TOKENS.uow, USER_READS],
    },
    { provide: CSV_EXPORT, useFactory: (uow: UnitOfWork, a: Audit) => new CsvExport(uow, a, CSV_SETTINGS, { warn: (obj, msg) => csvLogger.warn({ ...obj, msg }) }), inject: [TOKENS.uow, Audit] },
    { provide: ADMIN_EVENT_READS, useClass: PgAdminEventReads },
    {
      provide: CreateEventUseCase,
      useFactory: (e: EventRepository, o: OutboxWriter, c: CachePort, ids: IdGenerator, clock: Clock) => new CreateEventUseCase(e, o, c, ids, clock),
      inject: [EVENTS, TOKENS.outbox, TOKENS.cache, TOKENS.ids, TOKENS.clock],
    },
    {
      provide: AdminCreateEventUseCase,
      useFactory: (uow: UnitOfWork, u: UserRepository, c: CreateEventUseCase, a: Audit) => new AdminCreateEventUseCase(uow, u, c, a),
      inject: [TOKENS.uow, USERS, CreateEventUseCase, Audit],
    },
    {
      provide: UpdateEventUseCase,
      useFactory: (uow: UnitOfWork, e: EventRepository, p: PromoteService, o: OutboxWriter, a: Audit, c: CachePort, clock: Clock) =>
        new UpdateEventUseCase(uow, e, p, o, a, c, clock),
      inject: [TOKENS.uow, EVENTS, PromoteService, TOKENS.outbox, Audit, TOKENS.cache, TOKENS.clock],
    },
    {
      provide: CancelEventUseCase,
      useFactory: (uow: UnitOfWork, e: EventRepository, r: RegistrationRepository, o: OutboxWriter, a: Audit, c: CachePort, clock: Clock) =>
        new CancelEventUseCase(uow, e, r, o, a, c, clock),
      inject: [TOKENS.uow, EVENTS, REGISTRATIONS, TOKENS.outbox, Audit, TOKENS.cache, TOKENS.clock],
    },
    { provide: BulkCancelEventsUseCase, useFactory: (c: CancelEventUseCase) => new BulkCancelEventsUseCase(c), inject: [CancelEventUseCase] },
    {
      provide: AddRegistrationUseCase,
      useFactory: (
        uow: UnitOfWork,
        e: EventRepository,
        r: RegistrationRepository,
        u: UserRepository,
        o: OutboxWriter,
        a: Audit,
        c: CachePort,
        ids: IdGenerator,
        clock: Clock,
        h: Hooks,
      ) => new AddRegistrationUseCase(uow, e, r, u, o, a, c, ids, clock, h),
      inject: [TOKENS.uow, EVENTS, REGISTRATIONS, USERS, TOKENS.outbox, Audit, TOKENS.cache, TOKENS.ids, TOKENS.clock, TOKENS.hooks],
    },
    {
      provide: RemoveRegistrationUseCase,
      useFactory: (f: FreeSeatService, r: RegistrationRepository, a: Audit) => new RemoveRegistrationUseCase(f, r, a),
      inject: [FreeSeatService, REGISTRATIONS, Audit],
    },
    {
      provide: BulkRemoveRegistrationsUseCase,
      useFactory: (r: RemoveRegistrationUseCase) => new BulkRemoveRegistrationsUseCase(r),
      inject: [RemoveRegistrationUseCase],
    },
    {
      provide: AdminListEventsQuery,
      useFactory: (uow: UnitOfWork, r: AdminEventReads, clock: Clock) => new AdminListEventsQuery(uow, r, clock),
      inject: [TOKENS.uow, ADMIN_EVENT_READS, TOKENS.clock],
    },
    {
      provide: AdminGetEventQuery,
      useFactory: (uow: UnitOfWork, r: AdminEventReads, clock: Clock) => new AdminGetEventQuery(uow, r, clock),
      inject: [TOKENS.uow, ADMIN_EVENT_READS, TOKENS.clock],
    },
    {
      provide: ListEventRegistrationsQuery,
      useFactory: (uow: UnitOfWork, r: AdminEventReads) => new ListEventRegistrationsQuery(uow, r),
      inject: [TOKENS.uow, ADMIN_EVENT_READS],
    },
    {
      provide: ListPromotionsQuery,
      useFactory: (uow: UnitOfWork, r: AdminEventReads) => new ListPromotionsQuery(uow, r),
      inject: [TOKENS.uow, ADMIN_EVENT_READS],
    },
    { provide: OPS_READS, useClass: PgOpsReads },
    { provide: REDIS_MEMORY, useFactory: (r: Redis) => new RedisMemory(r), inject: [TOKENS.redis] },
    {
      provide: DashboardQuery,
      useFactory: (uow: UnitOfWork, r: OpsReads, clock: Clock) => new DashboardQuery(uow, r, clock),
      inject: [TOKENS.uow, OPS_READS, TOKENS.clock],
    },
    {
      provide: ListDeliveriesQuery,
      useFactory: (uow: UnitOfWork, r: OpsReads) => new ListDeliveriesQuery(uow, r),
      inject: [TOKENS.uow, OPS_READS],
    },
    { provide: ListAuditQuery, useFactory: (uow: UnitOfWork, r: OpsReads) => new ListAuditQuery(uow, r), inject: [TOKENS.uow, OPS_READS] },
    {
      provide: HealthQuery,
      useFactory: (uow: UnitOfWork, r: OpsReads, m: RedisMemoryPort) => new HealthQuery(uow, r, m, OUTBOX_CONSUMERS),
      inject: [TOKENS.uow, OPS_READS, REDIS_MEMORY],
    },
    {
      provide: RetryDeliveryUseCase,
      useFactory: (ops: OutboxOps, a: Audit) => new RetryDeliveryUseCase(ops, a),
      inject: [TOKENS.outboxOps, Audit],
    },
    {
      provide: UserDeletionConsumer,
      useFactory: (uow: UnitOfWork, r: RegistrationRepository, f: FreeSeatService, clock: Clock) => new UserDeletionConsumer(uow, r, f, clock),
      inject: [TOKENS.uow, REGISTRATIONS, FreeSeatService, TOKENS.clock],
    },
  ],
})
export class AdminModule {}
