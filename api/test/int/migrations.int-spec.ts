import { MikroORM } from '@mikro-orm/postgresql';
import { v7 as uuidv7 } from 'uuid';
import { AdminAuditEntity } from '../../src/admin/infrastructure/persistence/admin-audit.entity';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { ormOptions } from '../../src/shared/infrastructure/db/mikro-orm.config';
import { rollbackAll, runMigrations } from '../../src/shared/infrastructure/migrations/runner';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { resetDb, testEm } from '../support/db';
import { TEST_DATABASE_URL } from '../support/env';
import { insertEvent, insertUser } from '../support/factories';

/** T013: schema versioning (R§16, R§20) and the constraints of data-model.md. */
describe('migrations', () => {
  afterAll(async () => {
    // A failure midway must not break later specs.
    await runMigrations(TEST_DATABASE_URL);
  });

  it('happy: up → down → up', async () => {
    await runMigrations(TEST_DATABASE_URL);
    await rollbackAll(TEST_DATABASE_URL);
    const afterDown = await MikroORM.init(ormOptions(TEST_DATABASE_URL));
    try {
      expect(await afterDown.getMigrator().getExecutedMigrations()).toEqual([]);
    } finally {
      await afterDown.close(true);
    }
    await runMigrations(TEST_DATABASE_URL);
    const afterUp = await MikroORM.init(ormOptions(TEST_DATABASE_URL));
    try {
      const executed = await afterUp.getMigrator().getExecutedMigrations();
      expect(executed.map((m) => m.name)).toContain('Migration20261219000000_init');
    } finally {
      await afterUp.close(true);
    }
  });

  it('happy: the init migration matches the entities (no migration needed)', async () => {
    const orm = await MikroORM.init(ormOptions(TEST_DATABASE_URL));
    try {
      expect(await orm.getMigrator().checkMigrationNeeded()).toBe(false);
    } finally {
      await orm.close(true);
    }
  });

  describe('constraints', () => {
    let organizer: string;
    beforeEach(async () => {
      await resetDb();
      organizer = (await insertUser()).id;
    });

    it.each([0, 100001])('validation: capacity %d is rejected by CHECK', async (capacity) => {
      await expect(insertEvent({ createdBy: organizer, capacity })).rejects.toThrow(/event_capacity_check/);
    });

    it('edge: capacity 1 and 100,000 are accepted', async () => {
      await expect(insertEvent({ createdBy: organizer, capacity: 1 })).resolves.toHaveProperty('id');
      await expect(insertEvent({ createdBy: organizer, capacity: 100000 })).resolves.toHaveProperty('id');
    });

    it('negative: confirmed_count above capacity is rejected', async () => {
      const { id } = await insertEvent({ createdBy: organizer, capacity: 2 });
      const em = await testEm();
      await expect(em.nativeUpdate(EventEntity, { id }, { confirmedCount: 3 })).rejects.toThrow(
        /event_confirmed_count_check/,
      );
    });

    it('negative: negative counters are rejected', async () => {
      const { id } = await insertEvent({ createdBy: organizer });
      const em = await testEm();
      await expect(em.nativeUpdate(EventEntity, { id }, { confirmedCount: -1 })).rejects.toThrow(/check/);
      await expect(em.nativeUpdate(EventEntity, { id }, { waitlistCount: -1 })).rejects.toThrow(
        /event_waitlist_count_check/,
      );
    });

    it('negative: admin_audit is append-only (UPDATE and DELETE raise)', async () => {
      const em = await testEm();
      const id = uuidv7();
      em.create(AdminAuditEntity, { id, actorId: organizer, action: 'EXPORT', targetType: 'user', requestId: uuidv7() });
      await em.flush();
      await expect(em.nativeUpdate(AdminAuditEntity, { id }, { targetType: 'event' })).rejects.toThrow(
        /admin_audit_no_change/,
      );
      await expect(em.nativeDelete(AdminAuditEntity, { id })).rejects.toThrow(/admin_audit_no_change/);
    });

    it('negative: outbox_event pending_deliveries below 0 is rejected', async () => {
      const em = await testEm();
      em.create(OutboxEventEntity, {
        aggregateType: 'probe',
        aggregateId: uuidv7(),
        type: 'ProbeHappened',
        payload: { v: 1, data: {}, meta: { correlationId: 'x', aggregateVersion: 1 } },
        occurredAt: new Date(),
        pendingDeliveries: -1,
      });
      await expect(em.flush()).rejects.toThrow(/outbox_event_pending_check/);
    });
  });

  it('edge (coverage review): reset drops every table and the migrations table, then migrates up again', async () => {
    await insertUser();
    await runMigrations(TEST_DATABASE_URL, { reset: true });
    const orm = await MikroORM.init(ormOptions(TEST_DATABASE_URL));
    try {
      expect((await orm.getMigrator().getExecutedMigrations()).length).toBeGreaterThan(0);
      expect(await orm.em.fork().count(EventEntity, {})).toBe(0);
    } finally {
      await orm.close(true);
    }
    await resetDb();
  });
});
