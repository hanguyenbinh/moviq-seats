import 'reflect-metadata';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { loadConfig } from '../config';
import { EventEntity } from '../events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../identity/infrastructure/persistence/user.entity';
import { ormOptions } from '../shared/infrastructure/db/mikro-orm.config';
import { OutboxDeliveryEntity } from '../shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../shared/infrastructure/persistence/outbox-event.entity';

const STUCK_MS = 60_000;

/**
 * The R§18 invariants, read through MikroORM entities only (R§20; user decision 2026-12-20 "TS through ORM").
 * Returns one line per violation, `<check>: <ids>`; an empty list means every invariant holds. Comparisons between
 * columns run here in code, on rows the ORM loaded. Sized for the load scenarios (≤ a few thousand rows per table).
 */
export async function checkInvariants(em: EntityManager, now: Date = new Date()): Promise<string[]> {
  const out: string[] = [];
  const events = await em.find(EventEntity, {}, { fields: ['id', 'capacity', 'confirmedCount', 'waitlistCount', 'startsAt', 'status'] });
  const regs = await em.find(RegistrationEntity, { status: { $ne: 'CANCELLED' } }, { fields: ['id', 'eventId', 'userId', 'status', 'seq'] });
  const byEvent = new Map<string, (typeof regs)[number][]>();
  for (const r of regs) byEvent.set(r.eventId, [...(byEvent.get(r.eventId) ?? []), r]);

  for (const e of events) {
    const rows = byEvent.get(e.id) ?? [];
    const confirmed = rows.filter((r) => r.status === 'CONFIRMED').length;
    const waiting = rows.filter((r) => r.status === 'WAITLISTED');
    if (confirmed !== e.confirmedCount || waiting.length !== e.waitlistCount) {
      out.push(`counters: ${e.id} confirmed ${e.confirmedCount}/${confirmed} waitlist ${e.waitlistCount}/${waiting.length}`);
    }
    if (e.confirmedCount > e.capacity) out.push(`over-capacity: ${e.id}`);
    const notStarted = e.startsAt > now;
    if (notStarted && e.status === 'SCHEDULED' && e.waitlistCount > 0 && e.confirmedCount !== e.capacity) {
      out.push(`waitlist-with-free-seat: ${e.id}`);
    }
    // Positions are 1 + (waitlisted rows with a lower seq); they are contiguous when no two waitlisted rows share a seq.
    const seqs = waiting.map((r) => r.seq);
    if (new Set(seqs).size !== seqs.length) out.push(`positions: ${e.id}`);
    const users = new Set<string>();
    for (const r of rows) {
      if (users.has(r.userId)) out.push(`duplicate-active: ${e.id} ${r.userId}`);
      users.add(r.userId);
    }
  }

  const deleted = new Set(
    (await em.find(UserEntity, { status: 'DELETED' }, { fields: ['id'] })).map((u) => u.id),
  );
  const startsAt = new Map(events.map((e) => [e.id, e.startsAt]));
  for (const r of regs) {
    if (r.status === 'CONFIRMED' && deleted.has(r.userId) && (startsAt.get(r.eventId) ?? now) > now) {
      out.push(`deleted-user-confirmed: ${r.id}`);
    }
  }

  const promotions = await em.find(PromotionEntity, {}, { fields: ['id', 'reason', 'freedByRegistrationId'] });
  const freedIds = [...new Set(promotions.map((p) => p.freedByRegistrationId).filter((x): x is string => !!x))];
  const freed = new Map(
    (freedIds.length ? await em.find(RegistrationEntity, { id: { $in: freedIds } }, { fields: ['id', 'status'] }) : []).map((r) => [r.id, r.status]),
  );
  for (const p of promotions) {
    const nullable = p.reason === 'CAPACITY_INCREASE' || p.reason === 'SWEEPER';
    if (p.freedByRegistrationId === null ? !nullable : freed.get(p.freedByRegistrationId) !== 'CANCELLED') {
      out.push(`promotion-freed-by: ${p.id}`);
    }
  }

  const old = (
    await em.find(OutboxEventEntity, { occurredAt: { $lt: new Date(now.getTime() - STUCK_MS) }, pendingDeliveries: { $gt: 0 } }, { fields: ['id'] })
  ).map((o) => o.id);
  const stuck = old.length
    ? await em.find(OutboxDeliveryEntity, { outboxId: { $in: old }, deliveredAt: null, deadAt: null }, { fields: ['outboxId', 'consumer'] })
    : [];
  for (const d of stuck) out.push(`delivery-stuck: ${d.outboxId} ${d.consumer}`);

  const outbox = await em.find(OutboxEventEntity, {}, { fields: ['id', 'doneAt', 'pendingDeliveries'] });
  for (const o of outbox) if ((o.doneAt !== null) !== (o.pendingDeliveries === 0)) out.push(`outbox-done: ${o.id}`);
  return out;
}

if (require.main === module) {
  (async () => {
    const orm = await MikroORM.init(ormOptions(loadConfig(process.env).databaseUrl));
    try {
      const found = await checkInvariants(orm.em.fork());
      found.forEach((v) => console.log(v));
      console.log(`${found.length} violations`);
      process.exitCode = found.length ? 1 : 0;
    } finally {
      await orm.close(true);
    }
  })().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
