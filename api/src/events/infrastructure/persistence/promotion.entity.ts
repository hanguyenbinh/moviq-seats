import { Entity, Enum, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { EventEntity } from './event.entity';
import { RegistrationEntity } from './registration.entity';

export type PromotionReason = 'CANCEL' | 'ADMIN_REMOVE' | 'USER_DELETED' | 'CAPACITY_INCREASE' | 'SWEEPER';

/** Table promotion (data-model.md). */
@Entity({ tableName: 'promotion' })
@Index({ properties: ['eventId', 'createdAt', 'id'] })
export class PromotionEntity {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @ManyToOne(() => EventEntity, { fieldName: 'event_id', mapToPk: true })
  eventId!: string;

  @ManyToOne(() => RegistrationEntity, { fieldName: 'registration_id', mapToPk: true })
  registrationId!: string;

  @ManyToOne(() => RegistrationEntity, { fieldName: 'freed_by_registration_id', mapToPk: true, nullable: true })
  freedByRegistrationId: string | null = null;

  @Enum({ items: ['CANCEL', 'ADMIN_REMOVE', 'USER_DELETED', 'CAPACITY_INCREASE', 'SWEEPER'], type: 'text' })
  reason!: PromotionReason;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();
}
