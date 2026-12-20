import { Entity, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { OutboxEventEntity } from './outbox-event.entity';

/** Table outbox_delivery (data-model.md, R§7). Partial indexes: init migration (R§20). */
@Entity({ tableName: 'outbox_delivery' })
@Index({ properties: ['consumer', 'deliveredAt'] })
@Index({
  name: 'outbox_delivery_pending_partial',
  expression:
    'create index "outbox_delivery_pending_partial" on "outbox_delivery" ("consumer", "available_at", "outbox_id") where delivered_at is null and dead_at is null',
})
@Index({
  name: 'outbox_delivery_dead_partial',
  expression: 'create index "outbox_delivery_dead_partial" on "outbox_delivery" ("dead_at") where dead_at is not null',
})
export class OutboxDeliveryEntity {
  [OptionalProps]?: 'attempts';

  @ManyToOne(() => OutboxEventEntity, { fieldName: 'outbox_id', mapToPk: true, primary: true, deleteRule: 'cascade' })
  outboxId!: string;

  @PrimaryKey({ type: 'text' })
  consumer!: string;

  @Property({ type: 'integer', default: 0 })
  attempts = 0;

  @Property({ type: 'timestamptz' })
  availableAt!: Date;

  @Property({ type: 'uuid', nullable: true })
  leaseToken: string | null = null;

  @Property({ type: 'text', nullable: true })
  lastError: string | null = null;

  @Property({ type: 'timestamptz', nullable: true })
  firstFailedAt: Date | null = null;

  @Property({ type: 'timestamptz', nullable: true })
  deliveredAt: Date | null = null;

  @Property({ type: 'timestamptz', nullable: true })
  deadAt: Date | null = null;
}
