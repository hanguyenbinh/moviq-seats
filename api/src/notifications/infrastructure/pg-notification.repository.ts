import { FilterQuery } from '@mikro-orm/core';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { processOnce } from '../../shared/infrastructure/outbox/inbox';
import { EventEntity } from '../../events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../events/infrastructure/persistence/registration.entity';
import {
  NewNotification,
  NotificationFacts,
  NotificationKey,
  NotificationRepository,
  NotificationRow,
  NotificationSummary,
} from '../application/notification.repository';
import { NotificationEntity } from './persistence/notification.entity';

const ORDER = [{ occurredAt: 'desc' as const }, { id: 'desc' as const }];

/** notification through MikroORM entities only (R§20). */
export class PgNotificationRepository implements NotificationRepository {
  insertOnce(tx: Tx, outboxId: string, row: NewNotification): Promise<boolean> {
    return processOnce(tx, 'notifications', outboxId, async () => {
      const em = emOf(tx);
      em.create(NotificationEntity, row);
      await em.flush();
    });
  }

  async list(scope: ReadScope, userId: string, after: NotificationKey | undefined, limit: number): Promise<NotificationRow[]> {
    const where: FilterQuery<NotificationEntity> = after
      ? {
          userId,
          $or: [{ occurredAt: { $lt: new Date(after.at) } }, { occurredAt: new Date(after.at), id: { $lt: after.id } }],
        }
      : { userId };
    const rows = await emOf(scope).find(NotificationEntity, where, { orderBy: ORDER, limit });
    return rows.map((n) => ({
      id: n.id,
      kind: n.kind,
      messageKey: n.messageKey,
      params: n.params,
      occurredAt: n.occurredAt,
      readAt: n.readAt,
    }));
  }

  async summary(scope: ReadScope, userId: string): Promise<NotificationSummary> {
    const em = emOf(scope);
    const newest = await em.findOne(NotificationEntity, { userId }, { orderBy: ORDER });
    const unread = await em.count(NotificationEntity, { userId, readAt: null });
    return { newest: newest ? { occurredAt: newest.occurredAt, id: newest.id } : null, unread };
  }

  markRead(tx: Tx, userId: string, ids: string[] | null, now: Date): Promise<number> {
    const where: FilterQuery<NotificationEntity> = ids ? { userId, readAt: null, id: { $in: ids } } : { userId, readAt: null };
    return emOf(tx).nativeUpdate(NotificationEntity, where, { readAt: now });
  }
}

/** Event title / start and waitlist position for the consumer (R§7: payloads hold ids only). */
export class PgNotificationFacts implements NotificationFacts {
  async event(scope: ReadScope, eventId: string): Promise<{ title: string; startsAt: Date } | null> {
    const e = await emOf(scope).findOne(EventEntity, eventId);
    return e ? { title: e.title, startsAt: e.startsAt } : null;
  }

  async waitlistPosition(scope: ReadScope, registrationId: string): Promise<number | null> {
    const em = emOf(scope);
    const r = await em.findOne(RegistrationEntity, registrationId);
    if (!r) return null;
    return 1 + (await em.count(RegistrationEntity, { eventId: r.eventId, status: 'WAITLISTED', seq: { $lt: r.seq } }));
  }
}
