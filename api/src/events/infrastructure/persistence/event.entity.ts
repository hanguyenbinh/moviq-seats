import { BigIntType, Check, Entity, Enum, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';

export type EventStatus = 'SCHEDULED' | 'CANCELLED';

/** Table event (data-model.md). Trigram and partial sweeper indexes are raw expressions (init migration, R§20). */
@Entity({ tableName: 'event' })
@Index({ name: 'event_title_trgm', expression: 'create index "event_title_trgm" on "event" using gin ("title" gin_trgm_ops)' })
@Index({
  name: 'event_sweeper_partial',
  expression:
    'create index "event_sweeper_partial" on "event" ("id") where waitlist_count > 0 and confirmed_count < capacity',
})
@Index({ properties: ['status', 'startsAt', 'id'] })
@Check({ name: 'event_capacity_check', expression: 'capacity >= 1 and capacity <= 100000' })
@Check({ name: 'event_confirmed_count_check', expression: 'confirmed_count >= 0 and confirmed_count <= capacity' })
@Check({ name: 'event_waitlist_count_check', expression: 'waitlist_count >= 0' })
export class EventEntity {
  [OptionalProps]?: 'confirmedCount' | 'waitlistCount' | 'status' | 'version' | 'detailsVersion' | 'nextSeq' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'text' })
  title!: string;

  @Property({ type: 'timestamptz' })
  startsAt!: Date;

  @Property({ type: 'integer' })
  capacity!: number;

  @Property({ type: 'integer', default: 0 })
  confirmedCount = 0;

  @Property({ type: 'integer', default: 0 })
  waitlistCount = 0;

  @Enum({ items: ['SCHEDULED', 'CANCELLED'], type: 'text', default: 'SCHEDULED' })
  status: EventStatus = 'SCHEDULED';

  @Property({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null = null;

  @Property({ type: 'integer', default: 1 })
  version = 1;

  @Property({ type: 'integer', default: 1 })
  detailsVersion = 1;

  @Property({ type: new BigIntType('number'), default: 1 })
  nextSeq = 1;

  @ManyToOne(() => UserEntity, { fieldName: 'created_by', mapToPk: true, index: true })
  createdBy!: string;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz', defaultRaw: 'now()', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
