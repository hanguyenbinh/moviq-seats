import { Entity, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';

/** Test-only table written by the probe route (T011). Created by test/support/global-setup.ts. */
@Entity({ tableName: 'test_probe' })
export class TestProbeEntity {
  [OptionalProps]?: 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'uuid' })
  probeId!: string;

  @Property({ type: 'text' })
  idemKey!: string;

  @Property({ type: 'text', nullable: true })
  value: string | null = null;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();
}
