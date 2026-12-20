import { BigIntType, Check, Entity, Index, PrimaryKey, Property } from '@mikro-orm/core';

/** Table outbox_event (data-model.md, R§7). */
@Entity({ tableName: 'outbox_event' })
@Index({ properties: ['doneAt'] })
@Check({ name: 'outbox_event_pending_check', expression: 'pending_deliveries >= 0' })
@Check({
  name: 'outbox_event_done_check',
  expression: '(done_at is not null) = (pending_deliveries = 0)',
})
export class OutboxEventEntity {
  @PrimaryKey({ type: new BigIntType('string'), autoincrement: true })
  id!: string;

  @Property({ type: 'text' })
  aggregateType!: string;

  @Property({ type: 'text' })
  aggregateId!: string;

  @Property({ type: 'text' })
  type!: string;

  @Property({ type: 'json' })
  payload!: { v: number; data: Record<string, unknown>; meta: { correlationId: string; aggregateVersion: number } };

  @Property({ type: 'timestamptz' })
  occurredAt!: Date;

  @Property({ type: 'integer' })
  pendingDeliveries!: number;

  @Property({ type: 'timestamptz', nullable: true })
  doneAt: Date | null = null;
}
