import { Clock } from '../../../shared/application/clock';
import { CachePort } from '../../../shared/application/cache';
import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { EventRepository } from '../../../events/application/event.repository';
import { RegistrationRepository } from '../../../events/application/registration.repository';
import { DomainError } from '../../../shared/domain/domain-error';
import { Audit } from '../audit';
import { AdminActor } from '../users/user-batch';
import { lockAdminSet } from './event-batch';

/** POST /admin/events/:id/cancel (R§6 cancel event, R§7): every active row is cancelled with its own outbox event. */
export class CancelEventUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly events: EventRepository,
    private readonly registrations: RegistrationRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly cache: CachePort,
    private readonly clock: Clock,
  ) {}

  async execute(tx: Tx, p: { id: string; actor: AdminActor; requestId: string }): Promise<{ id: string; version: number }> {
    await tx.lockEvents([p.id]);
    const event = await this.events.findById(tx, p.id);
    if (!event) throw new DomainError('NOT_FOUND');
    const now = this.clock.now();
    // R§6 check order before any user lock: cancelled → started.
    event.assertOpen(now);
    await lockAdminSet(tx, p.actor, []);
    const had = event.cancelEvent(now);
    const { version } = event.snapshot();
    await this.events.update(tx, event);
    // R§7: one RegistrationCancelled per row. `cancelAllActive` writes the rows; the outbox events follow, in id order.
    const rows = await this.registrations.cancelAllActive(tx, p.id, now);
    await this.outbox.append(tx, {
      type: 'EventCancelled',
      aggregateType: 'event',
      aggregateId: p.id,
      data: {},
      aggregateVersion: version,
      correlationId: p.requestId,
    });
    for (const r of rows) {
      await this.outbox.append(tx, {
        type: 'RegistrationCancelled',
        aggregateType: 'registration',
        aggregateId: r.id,
        data: { eventId: p.id, userId: r.userId, reason: 'EVENT_CANCELLED' },
        aggregateVersion: version,
        correlationId: p.requestId,
      });
    }
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'EVENT_CANCEL',
      targetType: 'event',
      targetId: p.id,
      before: { status: 'SCHEDULED', confirmed: had.confirmed, waitlisted: had.waitlisted },
      after: { status: 'CANCELLED' },
      requestId: p.requestId,
    });
    tx.afterCommit(async () => {
      await this.cache.raiseFloor(`event:${p.id}`, version);
      await this.cache.incr('events:gen');
    });
    return { id: p.id, version };
  }
}
