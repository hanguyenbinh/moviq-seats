import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { UserRepository } from '../../../identity/application/user.repository';
import { CreateEventUseCase } from '../../../events/application/create-event.use-case';
import { EventDraft } from '../../../events/domain/event';
import { Audit } from '../audit';
import { AdminActor, readTarget } from '../users/user-batch';
import { lockAdminSet } from './event-batch';

/** POST /admin/events (R§6, R§13): an event for an ACTIVE organizer chosen by the admin. */
export class AdminCreateEventUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly createEvent: CreateEventUseCase,
    private readonly audit: Audit,
  ) {}

  prepare(input: { title: unknown; startsAt: unknown; capacity: unknown }): EventDraft {
    return this.createEvent.prepare(input);
  }

  async execute(
    tx: Tx,
    p: { draft: EventDraft; organizerId: string; actor: AdminActor; requestId: string },
  ): Promise<{ id: string; version: number }> {
    // The organizer must exist (404 before any lock); its status is decided under the lock (R§4 target re-check).
    await readTarget(this.uow, this.users, p.organizerId);
    const locked = await lockAdminSet(tx, p.actor, [p.organizerId]);
    if (locked.get(p.organizerId)?.status !== 'ACTIVE') throw new DomainError('USER_NOT_ACTIVE');
    const event = await this.createEvent.execute(tx, { draft: p.draft, userId: p.organizerId, requestId: p.requestId });
    const s = event.snapshot();
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'EVENT_CREATE',
      targetType: 'event',
      targetId: s.id,
      before: null,
      after: { title: s.title, startsAt: s.startsAt.toISOString(), capacity: s.capacity, organizerId: p.organizerId },
      requestId: p.requestId,
    });
    return { id: s.id, version: s.version };
  }
}
