import { Entity, Index, ManyToOne, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';

export type AuditAction =
  | 'USER_CREATE'
  | 'USER_UPDATE'
  | 'USER_DISABLE'
  | 'USER_ENABLE'
  | 'USER_DELETE'
  | 'USER_RESET_PASSWORD'
  | 'EVENT_CREATE'
  | 'EVENT_UPDATE'
  | 'EVENT_CANCEL'
  | 'REGISTRATION_ADD'
  | 'REGISTRATION_REMOVE'
  | 'OUTBOX_RETRY'
  | 'EXPORT';

/** Table admin_audit (data-model.md). Append-only trigger `admin_audit_no_change`: init migration (R§20). */
@Entity({ tableName: 'admin_audit' })
@Index({ properties: ['createdAt', 'id'] })
@Index({ properties: ['actorId', 'createdAt'] })
@Index({ properties: ['targetType', 'targetId'] })
export class AdminAuditEntity {
  [OptionalProps]?: 'createdAt' | 'before' | 'after';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @ManyToOne(() => UserEntity, { fieldName: 'actor_id', mapToPk: true })
  actorId!: string;

  @Property({ type: 'text' })
  action!: AuditAction;

  @Property({ type: 'text' })
  targetType!: string;

  @Property({ type: 'text', nullable: true })
  targetId: string | null = null;

  @Property({ type: 'json', nullable: true })
  before: Record<string, unknown> | null = null;

  @Property({ type: 'json', nullable: true })
  after: Record<string, unknown> | null = null;

  @Property({ type: 'text' })
  requestId!: string;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();
}
