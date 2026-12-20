import { Entity, Enum, Index, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';

/** Table idempotency_key (data-model.md, R§5). PK (user_id, key). */
@Entity({ tableName: 'idempotency_key' })
@Index({ properties: ['expiresAt'] })
export class IdempotencyKeyEntity {
  [OptionalProps]?: 'createdAt' | 'responseBody' | 'responseStatus';

  @PrimaryKey({ type: 'uuid' })
  userId!: string;

  @PrimaryKey({ type: 'text' })
  key!: string;

  @Property({ type: 'text' })
  method!: string;

  @Property({ type: 'text' })
  route!: string;

  @Property({ type: 'text' })
  requestHash!: string;

  @Enum({ items: ['IN_PROGRESS', 'COMPLETED'], type: 'text' })
  status!: 'IN_PROGRESS' | 'COMPLETED';

  @Property({ type: 'uuid' })
  leaseToken!: string;

  @Property({ type: 'timestamptz' })
  lockedUntil!: Date;

  @Property({ type: 'integer', nullable: true })
  responseStatus: number | null = null;

  @Property({ type: 'json', nullable: true })
  responseBody: unknown = null;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz' })
  expiresAt!: Date;
}
