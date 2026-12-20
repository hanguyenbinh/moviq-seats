import { v7 as uuidv7 } from 'uuid';
import { InboxEntity } from '../../src/shared/infrastructure/persistence/inbox.entity';
import { OutboxEventEntity } from '../../src/shared/infrastructure/persistence/outbox-event.entity';
import { createTestApp, ik, TestApp } from '../support/create-test-app';
import { resetDb, testEm } from '../support/db';
import { insertUser } from '../support/factories';
import { probeInboxEffect } from '../support/probe.module';
import { TestProbeEntity } from '../support/probe/test-probe.entity';

/** T018: inbox dedup for DB-only consumers (R§7). */
describe('inbox', () => {
  let t: TestApp;
  let outboxId: string;

  beforeAll(async () => {
    t = await createTestApp({ relay: false, scheduler: false });
  });
  afterAll(async () => t?.close());
  beforeEach(async () => {
    await resetDb();
    const user = (await insertUser()).id;
    await t.http().post(`/api/test/probe/${uuidv7()}`).set('x-test-user', user).set('Idempotency-Key', ik());
    outboxId = (await (await testEm()).findOneOrFail(OutboxEventEntity, { type: 'ProbeHappened' })).id;
  });

  const effectRows = async () => (await testEm()).count(TestProbeEntity, { idemKey: `inbox:${outboxId}` });

  it('happy: the first delivery runs the effect and records the inbox row', async () => {
    expect(await t.uow.write((tx) => probeInboxEffect(tx, outboxId))).toBe(true);
    expect(await effectRows()).toBe(1);
    expect(await (await testEm()).count(InboxEntity, { consumer: 'probe-inbox', outboxId })).toBe(1);
  });

  it('edge: the same delivery twice → one effect row; the repeat answers false', async () => {
    await t.uow.write((tx) => probeInboxEffect(tx, outboxId));
    expect(await t.uow.write((tx) => probeInboxEffect(tx, outboxId))).toBe(false);
    expect(await effectRows()).toBe(1);
  });

  it('edge: two parallel deliveries of the same event → one effect row', async () => {
    const results = await Promise.all([
      t.uow.write((tx) => probeInboxEffect(tx, outboxId)),
      t.uow.write((tx) => probeInboxEffect(tx, outboxId)),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await effectRows()).toBe(1);
  });

  it('negative: an effect that throws rolls back the inbox row too, so a redelivery runs it', async () => {
    await expect(
      t.uow.write(async (tx) => {
        await probeInboxEffect(tx, outboxId);
        throw new Error('boom after effect');
      }),
    ).rejects.toThrow('boom after effect');
    expect(await (await testEm()).count(InboxEntity, {})).toBe(0);
    expect(await t.uow.write((tx) => probeInboxEffect(tx, outboxId))).toBe(true);
    expect(await effectRows()).toBe(1);
  });
});
