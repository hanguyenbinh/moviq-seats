import { Module } from '@nestjs/common';
import { Clock } from '../shared/application/clock';
import { IdGenerator } from '../shared/application/id-generator';
import { UnitOfWork } from '../shared/application/unit-of-work';
import { TOKENS } from '../shared/tokens';
import { ListNotificationsQuery } from './application/list-notifications.query';
import { MarkReadUseCase } from './application/mark-read.use-case';
import { NotificationFacts, NotificationRepository } from './application/notification.repository';
import { NotifyConsumer } from './application/notify.consumer';
import { PgNotificationFacts, PgNotificationRepository } from './infrastructure/pg-notification.repository';
import { NotificationsController } from './web/notifications.controller';

const NOTIFICATIONS = Symbol('NotificationRepository');
const FACTS = Symbol('NotificationFacts');

/** US7 wiring (T109). Shared ports come from the global AppModule; `NotifyConsumer` is registered in `ConsumerRegistry`. */
@Module({
  controllers: [NotificationsController],
  providers: [
    { provide: NOTIFICATIONS, useClass: PgNotificationRepository },
    { provide: FACTS, useClass: PgNotificationFacts },
    {
      provide: ListNotificationsQuery,
      useFactory: (u: UnitOfWork, r: NotificationRepository) => new ListNotificationsQuery(u, r),
      inject: [TOKENS.uow, NOTIFICATIONS],
    },
    {
      provide: MarkReadUseCase,
      useFactory: (u: UnitOfWork, r: NotificationRepository, c: Clock) => new MarkReadUseCase(u, r, c),
      inject: [TOKENS.uow, NOTIFICATIONS, TOKENS.clock],
    },
    {
      provide: NotifyConsumer,
      useFactory: (u: UnitOfWork, r: NotificationRepository, f: NotificationFacts, ids: IdGenerator) =>
        new NotifyConsumer(u, r, f, ids),
      inject: [TOKENS.uow, NOTIFICATIONS, FACTS, TOKENS.ids],
    },
  ],
})
export class NotificationsModule {}
