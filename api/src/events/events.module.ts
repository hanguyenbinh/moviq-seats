import { Logger, Module } from '@nestjs/common';
import { CachePort } from '../shared/application/cache';
import { Clock } from '../shared/application/clock';
import { IdGenerator } from '../shared/application/id-generator';
import { OutboxWriter } from '../shared/application/outbox';
import { TOKENS } from '../shared/tokens';
import { CreateEventUseCase } from './application/create-event.use-case';
import { EventRepository } from './application/event.repository';
import { EventCachePort, EventReads } from './application/event-reads';
import { GetEventQuery } from './application/get-event.query';
import { GetMyStatusQuery } from './application/get-my-status.query';
import { ListAttendeesQuery } from './application/list-attendees.query';
import { ListEventsQuery } from './application/list-events.query';
import { ListWaitlistQuery } from './application/list-waitlist.query';
import { GetManageViewQuery } from './application/get-manage-view.query';
import { UnitOfWork } from '../shared/application/unit-of-work';
import { RedisEventCache } from './infrastructure/event-cache';
import { PgEventReads } from './infrastructure/pg-event-reads';
import { PgManageReads } from './infrastructure/pg-manage-reads';
import { ManageReads } from './application/manage-reads';
import { PgEventRepository } from './infrastructure/pg-event.repository';
import { EVENTS, EventsController, READS, REGISTRATIONS } from './web/events.controller';
import { RegistrationRepository } from './application/registration.repository';
import { SignUpUseCase } from './application/sign-up.use-case';
import { PgRegistrationRepository } from './infrastructure/pg-registration.repository';
import { Hooks } from '../shared/application/hooks';
import { CancelRegistrationUseCase } from './application/cancel-registration.use-case';
import { FreeSeatService } from './application/free-seat.service';
import { PromoteService } from './application/promote.service';
import { PromotionSweeperJob } from './application/promotion-sweeper.job';

const EVENT_CACHE = Symbol('EventCache');
const MANAGE_READS = Symbol('ManageReads');

/** US2 + US3 + US4 + US5 wiring (T057, T064, T072, T080). Shared ports come from the global AppModule. */
@Module({
  controllers: [EventsController],
  providers: [
    { provide: EVENTS, useClass: PgEventRepository },
    { provide: READS, useClass: PgEventReads },
    { provide: REGISTRATIONS, useClass: PgRegistrationRepository },
    { provide: EVENT_CACHE, useFactory: (c: CachePort) => new RedisEventCache(c), inject: [TOKENS.cache] },
    {
      provide: GetEventQuery,
      useFactory: (u: UnitOfWork, r: EventReads, c: EventCachePort, clock: Clock) => new GetEventQuery(u, r, c, clock),
      inject: [TOKENS.uow, READS, EVENT_CACHE, TOKENS.clock],
    },
    {
      provide: GetMyStatusQuery,
      useFactory: (u: UnitOfWork, r: EventReads, clock: Clock) => new GetMyStatusQuery(u, r, clock),
      inject: [TOKENS.uow, READS, TOKENS.clock],
    },
    {
      provide: ListEventsQuery,
      useFactory: (u: UnitOfWork, r: EventReads, c: EventCachePort, clock: Clock) => new ListEventsQuery(u, r, c, clock),
      inject: [TOKENS.uow, READS, EVENT_CACHE, TOKENS.clock],
    },
    {
      provide: ListAttendeesQuery,
      useFactory: (u: UnitOfWork, r: EventReads, c: EventCachePort) => new ListAttendeesQuery(u, r, c),
      inject: [TOKENS.uow, READS, EVENT_CACHE],
    },
    {
      provide: ListWaitlistQuery,
      useFactory: (u: UnitOfWork, r: EventReads, c: EventCachePort) => new ListWaitlistQuery(u, r, c),
      inject: [TOKENS.uow, READS, EVENT_CACHE],
    },
    { provide: MANAGE_READS, useClass: PgManageReads },
    {
      provide: GetManageViewQuery,
      useFactory: (u: UnitOfWork, m: ManageReads, r: EventReads) => new GetManageViewQuery(u, m, r),
      inject: [TOKENS.uow, MANAGE_READS, READS],
    },
    {
      provide: CreateEventUseCase,
      useFactory: (e: EventRepository, o: OutboxWriter, c: CachePort, ids: IdGenerator, clock: Clock) =>
        new CreateEventUseCase(e, o, c, ids, clock),
      inject: [EVENTS, TOKENS.outbox, TOKENS.cache, TOKENS.ids, TOKENS.clock],
    },
    {
      provide: SignUpUseCase,
      useFactory: (e: EventRepository, r: RegistrationRepository, o: OutboxWriter, c: CachePort, ids: IdGenerator, clock: Clock) =>
        new SignUpUseCase(e, r, o, c, ids, clock),
      inject: [EVENTS, REGISTRATIONS, TOKENS.outbox, TOKENS.cache, TOKENS.ids, TOKENS.clock],
    },
    {
      provide: PromoteService,
      useFactory: (r: RegistrationRepository, o: OutboxWriter, ids: IdGenerator) => new PromoteService(r, o, ids),
      inject: [REGISTRATIONS, TOKENS.outbox, TOKENS.ids],
    },
    {
      provide: FreeSeatService,
      useFactory: (e: EventRepository, r: RegistrationRepository, p: PromoteService, o: OutboxWriter, c: CachePort, clock: Clock, h: Hooks) =>
        new FreeSeatService(e, r, p, o, c, clock, h),
      inject: [EVENTS, REGISTRATIONS, PromoteService, TOKENS.outbox, TOKENS.cache, TOKENS.clock, TOKENS.hooks],
    },
    {
      provide: CancelRegistrationUseCase,
      useFactory: (f: FreeSeatService) => new CancelRegistrationUseCase(f),
      inject: [FreeSeatService],
    },
    {
      provide: PromotionSweeperJob,
      useFactory: (u: UnitOfWork, e: EventRepository, p: PromoteService, c: CachePort, clock: Clock) => new PromotionSweeperJob(u, e, p, c, clock, (id, err) =>
          new Logger(PromotionSweeperJob.name).error(`promotion of event ${id} failed: ${err instanceof Error ? err.message : String(err)}`),
        ),
      inject: [TOKENS.uow, EVENTS, PromoteService, TOKENS.cache, TOKENS.clock],
    },
  ],
  // The admin console reuses "free a seat" and the repositories (user deletion, admin remove, T098 / T099).
  exports: [FreeSeatService, PromoteService, EVENTS, REGISTRATIONS],
})
export class EventsModule {}
