import { Entity, Enum, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { EventEntity } from '../../../events/infrastructure/persistence/event.entity';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';

export type NotificationKind = 'CONFIRMED' | 'WAITLISTED' | 'PROMOTED' | 'REMOVED_BY_ADMIN' | 'EVENT_CANCELLED';

/** Table notification (data-model.md). Desc index and partial unread index: init migration (R§20). */
@Entity({ tableName: 'notification' })
@Index({ properties: ['createdAt'] })
@Index({
  name: 'notification_user_occurred_index',
  expression: 'create index "notification_user_occurred_index" on "notification" ("user_id", "occurred_at" desc, "id" desc)',
})
@Index({
  name: 'notification_unread_partial',
  expression: 'create index "notification_unread_partial" on "notification" ("user_id") where read_at is null',
})
export class NotificationEntity {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @ManyToOne(() => UserEntity, { fieldName: 'user_id', mapToPk: true })
  userId!: string;

  @ManyToOne(() => EventEntity, { fieldName: 'event_id', mapToPk: true, nullable: true })
  eventId: string | null = null;

  @Enum({ items: ['CONFIRMED', 'WAITLISTED', 'PROMOTED', 'REMOVED_BY_ADMIN', 'EVENT_CANCELLED'], type: 'text' })
  kind!: NotificationKind;

  @Property({ type: 'text' })
  messageKey!: string;

  @Property({ type: 'json' })
  params!: Record<string, unknown>;

  @Property({ type: 'timestamptz' })
  occurredAt!: Date;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz', nullable: true })
  readAt: Date | null = null;
}
