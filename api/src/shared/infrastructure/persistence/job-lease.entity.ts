import { Entity, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';

/** Table job_lease (data-model.md, R§7, R§20): one row per scheduled job. */
@Entity({ tableName: 'job_lease' })
export class JobLeaseEntity {
  [OptionalProps]?: 'expiresAt';

  @PrimaryKey({ type: 'text' })
  job!: string;

  @Property({ type: 'text', nullable: true })
  owner: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  leaseToken: string | null = null;

  @Property({ type: 'timestamptz', defaultRaw: `'1970-01-01 00:00:00+00'::timestamptz` })
  expiresAt: Date = new Date(0);
}
