import { Entity, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { OutboxEventEntity } from './outbox-event.entity';

/** Table inbox (data-model.md). Used only by the notifications consumer. */
@Entity({ tableName: 'inbox' })
export class InboxEntity {
  [OptionalProps]?: 'processedAt';

  @PrimaryKey({ type: 'text' })
  consumer!: string;

  @ManyToOne(() => OutboxEventEntity, { fieldName: 'outbox_id', mapToPk: true, primary: true, deleteRule: 'cascade' })
  outboxId!: string;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  processedAt: Date = new Date();
}
