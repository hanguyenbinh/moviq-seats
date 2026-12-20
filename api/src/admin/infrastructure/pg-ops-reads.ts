import { FilterQuery } from '@mikro-orm/core';
import { EventEntity } from '../../events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { ReadScope } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { OutboxDeliveryEntity } from '../../shared/infrastructure/persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../../shared/infrastructure/persistence/outbox-event.entity';
import {
  AuditFilters,
  AuditKey,
  AuditListRow,
  ConsumerCounts,
  DashboardEventRow,
  DeliveryCounts,
  DeliveryFilters,
  DeliveryKey,
  DeliveryRow,
  OpsReads,
} from '../application/ops-reads';
import { AdminAuditEntity } from './persistence/admin-audit.entity';

const PENDING: FilterQuery<OutboxDeliveryEntity> = { deliveredAt: null, deadAt: null };
const DEAD: FilterQuery<OutboxDeliveryEntity> = { deadAt: { $ne: null } };

/** Reads of the dashboard, health, outbox and audit routes through MikroORM entities only (R§20). */
export class PgOpsReads implements OpsReads {
  async userCounts(scope: ReadScope): Promise<{ active: number; disabled: number }> {
    const em = emOf(scope);
    const [active, disabled] = await Promise.all([em.count(UserEntity, { status: 'ACTIVE' }), em.count(UserEntity, { status: 'DISABLED' })]);
    return { active, disabled };
  }

  /**
   * `full` compares two columns (`confirmed_count`, `capacity`): with no raw SQL (R§20) the dashboard decides it on the rows,
   * as PgAdminEventReads does for the events list.
   */
  async dashboardEvents(scope: ReadScope): Promise<DashboardEventRow[]> {
    const rows = await emOf(scope).find(EventEntity, {}, { fields: ['id', 'title', 'startsAt', 'capacity', 'confirmedCount', 'waitlistCount', 'status'] });
    return rows.map((e) => ({
      id: e.id,
      title: e.title,
      startsAt: e.startsAt,
      capacity: e.capacity,
      confirmedCount: e.confirmedCount,
      waitlistCount: e.waitlistCount,
      status: e.status,
    }));
  }

  async registrationCounts(scope: ReadScope): Promise<{ confirmed: number; waitlisted: number }> {
    const em = emOf(scope);
    const [confirmed, waitlisted] = await Promise.all([
      em.count(RegistrationEntity, { status: 'CONFIRMED' }),
      em.count(RegistrationEntity, { status: 'WAITLISTED' }),
    ]);
    return { confirmed, waitlisted };
  }

  registrationsCreatedBetween(scope: ReadScope, from: Date, to: Date): Promise<number> {
    return emOf(scope).count(RegistrationEntity, { createdAt: { $gte: from, $lt: to } });
  }

  async deliveryCounts(scope: ReadScope, consumers: readonly string[]): Promise<DeliveryCounts> {
    const em = emOf(scope);
    const countsOf = async (consumer?: string): Promise<ConsumerCounts> => {
      const scoped = consumer === undefined ? {} : { consumer };
      const [pending, dead] = await Promise.all([
        em.count(OutboxDeliveryEntity, { ...PENDING, ...scoped }),
        em.count(OutboxDeliveryEntity, { ...DEAD, ...scoped }),
      ]);
      return { pending, dead };
    };
    const total = await countsOf();
    const perConsumer: Record<string, ConsumerCounts> = {};
    for (const c of consumers) perConsumer[c] = await countsOf(c);
    return { ...total, perConsumer };
  }

  async deliveries(scope: ReadScope, f: DeliveryFilters, after: DeliveryKey | undefined, limit: number): Promise<DeliveryRow[]> {
    const em = emOf(scope);
    const and: FilterQuery<OutboxDeliveryEntity>[] = [];
    if (f.status === 'pending') and.push(PENDING);
    if (f.status === 'delivered') and.push({ deliveredAt: { $ne: null } });
    if (f.status === 'dead') and.push(DEAD);
    if (f.consumer !== undefined) and.push({ consumer: f.consumer });
    // type and the time window live on the event row: matched through the delivery's `outbox_id` relation.
    const onEvent: FilterQuery<OutboxEventEntity> = {};
    if (f.type !== undefined) onEvent.type = f.type;
    if (f.from || f.to) onEvent.occurredAt = { ...(f.from ? { $gte: f.from } : {}), ...(f.to ? { $lt: f.to } : {}) };
    if (Object.keys(onEvent).length > 0) and.push({ outboxId: onEvent } as unknown as FilterQuery<OutboxDeliveryEntity>);
    if (after) and.push({ $or: [{ outboxId: { $lt: after.outboxId } }, { outboxId: after.outboxId, consumer: { $gt: after.consumer } }] });
    const rows = await em.find(OutboxDeliveryEntity, and.length ? { $and: and } : {}, { orderBy: [{ outboxId: 'desc' }, { consumer: 'asc' }], limit });
    const events = new Map(
      (rows.length ? await em.find(OutboxEventEntity, { id: { $in: [...new Set(rows.map((r) => r.outboxId))] } }) : []).map((e) => [e.id, e]),
    );
    // `outbox_delivery.outbox_id` is a foreign key to `outbox_event`: every delivery has its event.
    return rows.map((r) => {
      const e = events.get(r.outboxId)!;
      return {
        outboxId: r.outboxId,
        consumer: r.consumer,
        type: e.type,
        aggregateId: e.aggregateId,
        occurredAt: e.occurredAt,
        attempts: r.attempts,
        lastError: r.lastError,
        availableAt: r.availableAt,
        deliveredAt: r.deliveredAt,
        deadAt: r.deadAt,
      };
    });
  }

  /**
   * Newest first by `id`: audit ids are uuid v7 (time ordered), so the keyset needs no timestamp. A `created_at` key would
   * be cut to milliseconds by the JS Date and could skip rows with the same millisecond (the column keeps microseconds).
   */
  async audit(scope: ReadScope, f: AuditFilters, after: AuditKey | undefined, limit: number): Promise<AuditListRow[]> {
    const em = emOf(scope);
    const and: FilterQuery<AdminAuditEntity>[] = [];
    if (f.actorId !== undefined) and.push({ actorId: f.actorId });
    if (f.action !== undefined) and.push({ action: f.action });
    if (f.targetType !== undefined) and.push({ targetType: f.targetType });
    if (f.targetId !== undefined) and.push({ targetId: f.targetId });
    if (f.from) and.push({ createdAt: { $gte: f.from } });
    if (f.to) and.push({ createdAt: { $lt: f.to } });
    if (after) and.push({ id: { $lt: after.id } });
    const rows = await em.find(AdminAuditEntity, and.length ? { $and: and } : {}, { orderBy: { id: 'desc' }, limit });
    const actors = rows.length
      ? await em.find(UserEntity, { id: { $in: [...new Set(rows.map((r) => r.actorId))] } }, { fields: ['id', 'name', 'status'] })
      : [];
    // `admin_audit.actor_id` is a foreign key: every actor row exists (users are soft-deleted, FR-018).
    const byId = new Map(actors.map((u) => [u.id, u]));
    return rows.map((r) => {
      const actor = byId.get(r.actorId)!;
      return {
        id: r.id,
        actorId: r.actorId,
        actorName: actor.status === 'DELETED' ? null : actor.name,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        before: r.before,
        after: r.after,
        requestId: r.requestId,
        createdAt: r.createdAt,
      };
    });
  }
}
