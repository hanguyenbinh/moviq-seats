import {
  NewNotification,
  NotificationFacts,
  NotificationKey,
  NotificationRepository,
  NotificationRow,
  NotificationSummary,
} from '../../../src/notifications/application/notification.repository';
import { ReadScope, Tx } from '../../../src/shared/application/unit-of-work';

interface Stored extends NewNotification {
  readAt: Date | null;
}

/** In-memory notification table with an inbox set, for notifications unit specs. */
export class FakeNotifications implements NotificationRepository {
  rows: Stored[] = [];
  inbox = new Set<string>();
  /** Set to make `insertOnce` throw (a failing delivery). */
  failInsert: Error | null = null;

  async insertOnce(_tx: Tx, outboxId: string, row: NewNotification): Promise<boolean> {
    if (this.failInsert) throw this.failInsert;
    if (this.inbox.has(outboxId)) return false;
    this.inbox.add(outboxId);
    this.rows.push({ ...row, readAt: null });
    return true;
  }

  private ordered(userId: string): Stored[] {
    return this.rows
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? 1 : -1));
  }

  async list(_scope: ReadScope, userId: string, after: NotificationKey | undefined, limit: number): Promise<NotificationRow[]> {
    const rows = this.ordered(userId).filter(
      (r) =>
        !after ||
        r.occurredAt.getTime() < Date.parse(after.at) ||
        (r.occurredAt.getTime() === Date.parse(after.at) && r.id < after.id),
    );
    return rows.slice(0, limit).map(({ id, kind, messageKey, params, occurredAt, readAt }) => ({ id, kind, messageKey, params, occurredAt, readAt }));
  }

  async summary(_scope: ReadScope, userId: string): Promise<NotificationSummary> {
    const rows = this.ordered(userId);
    return {
      newest: rows[0] ? { occurredAt: rows[0].occurredAt, id: rows[0].id } : null,
      unread: rows.filter((r) => r.readAt === null).length,
    };
  }

  async markRead(_tx: Tx, userId: string, ids: string[] | null, now: Date): Promise<number> {
    const hit = this.rows.filter((r) => r.userId === userId && r.readAt === null && (ids === null || ids.includes(r.id)));
    for (const r of hit) r.readAt = now;
    return hit.length;
  }
}

/** Event titles and waitlist positions the consumer reads at delivery time. */
export class FakeNotificationFacts implements NotificationFacts {
  events = new Map<string, { title: string; startsAt: Date }>();
  positions = new Map<string, number>();
  async event(_scope: ReadScope, eventId: string): Promise<{ title: string; startsAt: Date } | null> {
    return this.events.get(eventId) ?? null;
  }
  async waitlistPosition(_scope: ReadScope, registrationId: string): Promise<number | null> {
    return this.positions.get(registrationId) ?? null;
  }
}
