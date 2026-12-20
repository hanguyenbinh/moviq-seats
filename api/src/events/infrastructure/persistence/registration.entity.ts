import { BigIntType, Entity, Enum, Index, ManyToOne, OptionalProps, PrimaryKey, Property, Unique } from '@mikro-orm/core';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';
import { EventEntity } from './event.entity';

export type RegistrationStatus = 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
export type CancelledBy = 'SELF' | 'ADMIN' | 'EVENT_CANCELLED' | 'USER_DELETED';

/** Table registration (data-model.md). Partial unique (event_id, user_id) where not CANCELLED: init migration (R§20). */
@Entity({ tableName: 'registration' })
@Unique({ properties: ['eventId', 'seq'] })
@Index({ properties: ['eventId', 'status', 'seq'] })
@Index({ properties: ['userId', 'status'] })
@Index({ properties: ['createdAt'] })
@Index({
  name: 'registration_active_unique',
  expression:
    'create unique index "registration_active_unique" on "registration" ("event_id", "user_id") where status <> \'CANCELLED\'',
})
export class RegistrationEntity {
  [OptionalProps]?: 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @ManyToOne(() => EventEntity, { fieldName: 'event_id', mapToPk: true })
  eventId!: string;

  @ManyToOne(() => UserEntity, { fieldName: 'user_id', mapToPk: true })
  userId!: string;

  @Enum({ items: ['CONFIRMED', 'WAITLISTED', 'CANCELLED'], type: 'text' })
  status!: RegistrationStatus;

  @Property({ type: new BigIntType('number') })
  seq!: number;

  @Property({ type: 'timestamptz', nullable: true })
  confirmedAt: Date | null = null;

  @Property({ type: 'timestamptz', nullable: true })
  cancelledAt: Date | null = null;

  @Enum({ items: ['SELF', 'ADMIN', 'EVENT_CANCELLED', 'USER_DELETED'], type: 'text', nullable: true })
  cancelledBy: CancelledBy | null = null;

  @Property({ type: 'uuid', nullable: true })
  cancelledByUserId: string | null = null;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz', defaultRaw: 'now()', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
