import { ReadScope, Tx } from '../../shared/application/unit-of-work';

export type NotificationKind = 'CONFIRMED' | 'WAITLISTED' | 'PROMOTED' | 'REMOVED_BY_ADMIN' | 'EVENT_CANCELLED';

export interface NewNotification {
  id: string;
  userId: string;
  eventId: string;
  kind: NotificationKind;
  messageKey: string;
  params: Record<string, unknown>;
  occurredAt: Date;
}

export interface NotificationRow {
  id: string;
  kind: NotificationKind;
  messageKey: string;
  params: Record<string, unknown>;
  occurredAt: Date;
  readAt: Date | null;
}

/** Sort key of the list `(occurred_at desc, id desc)`; `at` is an ISO instant. */
export interface NotificationKey {
  at: string;
  id: string;
}

export interface NotificationSummary {
  /** The row first in list order, or null when the user has none. */
  newest: { occurredAt: Date; id: string } | null;
  unread: number;
}

/** notification access (R§20: ORM only, in infrastructure). */
export interface NotificationRepository {
  /** Inbox (R§7): records `(notifications, outboxId)` and inserts the row in the caller's tx; false for a repeat delivery. */
  insertOnce(tx: Tx, outboxId: string, row: NewNotification): Promise<boolean>;
  /** The user's rows after `after` in list order, at most `limit`. */
  list(scope: ReadScope, userId: string, after: NotificationKey | undefined, limit: number): Promise<NotificationRow[]>;
  summary(scope: ReadScope, userId: string): Promise<NotificationSummary>;
  /** Sets `read_at = now` on the caller's unread rows (`ids` null → all); returns the rows changed. Never touches other users' rows. */
  markRead(tx: Tx, userId: string, ids: string[] | null, now: Date): Promise<number>;
}

/** What the consumer reads at delivery time, because payloads hold ids only (R§7). */
export interface NotificationFacts {
  event(scope: ReadScope, eventId: string): Promise<{ title: string; startsAt: Date } | null>;
  /** 1 + the WAITLISTED rows of the registration's event with a lower `seq` (R§6); null when the registration is gone. */
  waitlistPosition(scope: ReadScope, registrationId: string): Promise<number | null>;
}
