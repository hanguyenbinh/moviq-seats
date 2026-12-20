import { Clock } from '../../../shared/application/clock';
import { CachePort } from '../../../shared/application/cache';
import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { EventRepository } from '../../../events/application/event.repository';
import { PromoteService } from '../../../events/application/promote.service';
import { EventPatch, validateEventPatch } from '../../../events/domain/event';
import { DomainError } from '../../../shared/domain/domain-error';
import { Audit } from '../audit';
import { AdminActor } from '../users/user-batch';
import { lockAdminSet } from './event-batch';

/** PATCH /admin/events/:id (R§12 order 404 → 428 → 412 → 409; R§6 capacity change). */
export class UpdateEventUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly events: EventRepository,
    private readonly promote: PromoteService,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly cache: CachePort,
    private readonly clock: Clock,
  ) {}

  prepare(input: { title?: unknown; startsAt?: unknown; capacity?: unknown }): EventPatch {
    return validateEventPatch(input, this.clock.now());
  }

  async execute(
    tx: Tx,
    p: { id: string; ifMatch: number | undefined; patch: EventPatch; actor: AdminActor; requestId: string },
  ): Promise<{ id: string; promotedUserIds: string[]; changed: boolean }> {
    // R§12 order: 404 → 428 → 412 → 409. Reads that need no lock come first.
    if (!(await this.events.findById(this.uow.read(), p.id))) throw new DomainError('NOT_FOUND');
    if (p.ifMatch === undefined) throw new DomainError('PRECONDITION_REQUIRED');
    await tx.lockEvents([p.id]);
    // Found by the read above; events are never deleted (FR-018), so the locked read finds it too.
    const event = (await this.events.findById(tx, p.id))!;
    const before = event.snapshot();
    if (before.detailsVersion !== p.ifMatch) throw new DomainError('VERSION_CONFLICT');
    const now = this.clock.now();
    event.assertOpen(now);
    // Capacity up with people waiting: candidates are read under the event lock, before the one user batch (R§4, R§6).
    const free = p.patch.capacity === undefined ? 0 : p.patch.capacity - before.confirmedCount;
    const candidates = p.patch.capacity !== undefined && p.patch.capacity > before.capacity && before.waitlistCount > 0 && free > 0
      ? await this.promote.candidates(tx, p.id, free)
      : [];
    const locked = await lockAdminSet(tx, p.actor, candidates.map((c) => c.snapshot().userId));
    const out = event.edit({
      patch: p.patch,
      now,
      candidates: candidates.map((r) => ({ registration: r, userStatus: locked.get(r.snapshot().userId)?.status ?? 'DELETED' })),
    });
    if (!out.changed) return { id: p.id, promotedUserIds: [], changed: false };
    const after = event.snapshot();
    await this.events.update(tx, event);
    await this.outbox.append(tx, {
      type: 'EventUpdated',
      aggregateType: 'event',
      aggregateId: p.id,
      data: {},
      aggregateVersion: after.version,
      correlationId: p.requestId,
    });
    await this.promote.apply(tx, { event, out, reason: 'CAPACITY_INCREASE', freedBy: null, requestId: p.requestId });
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'EVENT_UPDATE',
      targetType: 'event',
      targetId: p.id,
      before: { title: before.title, startsAt: before.startsAt.toISOString(), capacity: before.capacity },
      after: { title: after.title, startsAt: after.startsAt.toISOString(), capacity: after.capacity },
      requestId: p.requestId,
    });
    // R§9: the summary floor and the list generation move after commit (the cache-invalidator repeats them).
    tx.afterCommit(async () => {
      await this.cache.raiseFloor(`event:${p.id}`, after.version);
      await this.cache.incr('events:gen');
    });
    return { id: p.id, promotedUserIds: out.promoted.map((r) => r.snapshot().userId), changed: true };
  }
}
