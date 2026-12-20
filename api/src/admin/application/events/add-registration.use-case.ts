import { CachePort } from '../../../shared/application/cache';
import { Clock } from '../../../shared/application/clock';
import { Hooks } from '../../../shared/application/hooks';
import { IdGenerator } from '../../../shared/application/id-generator';
import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { UserRepository } from '../../../identity/application/user.repository';
import { EventRepository } from '../../../events/application/event.repository';
import { RegistrationRepository } from '../../../events/application/registration.repository';
import { DomainError } from '../../../shared/domain/domain-error';
import { Audit } from '../audit';
import { AdminActor, readTarget } from '../users/user-batch';
import { lockAdminSet } from './event-batch';

export interface AddRegistrationResult {
  registrationId: string;
  status: 'CONFIRMED' | 'WAITLISTED';
  version: number;
}

/** POST /admin/events/:id/registrations (R§6 admin add attendee, CT-27): the target user is in the user lock batch. */
export class AddRegistrationUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly events: EventRepository,
    private readonly registrations: RegistrationRepository,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly cache: CachePort,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly hooks: Hooks,
  ) {}

  async execute(tx: Tx, p: { eventId: string; userId: string; actor: AdminActor; requestId: string }): Promise<AddRegistrationResult> {
    // R§12: 404s first, with no lock. The target is read here and decided again under the lock (CT-27).
    if (!(await this.events.findById(this.uow.read(), p.eventId))) throw new DomainError('NOT_FOUND');
    await readTarget(this.uow, this.users, p.userId);
    await this.hooks.point('afterTargetRead');
    await tx.lockEvents([p.eventId]);
    // Found by the read above; events are never deleted (FR-018), so the locked read finds it too.
    const event = (await this.events.findById(tx, p.eventId))!;
    const now = this.clock.now();
    // R§6 check order before any user lock: cancelled → started.
    event.assertOpen(now);
    const locked = await lockAdminSet(tx, p.actor, [p.userId]);
    if (locked.get(p.userId)?.status !== 'ACTIVE') throw new DomainError('USER_NOT_ACTIVE');
    const active = await this.registrations.findActive(tx, p.eventId, p.userId);
    const { alreadySignedUp, registration } = event.signUp({ registrationId: this.ids.next(), userId: p.userId, now, active });
    // The admin path maps "already signed up" to 409 (R§6).
    if (alreadySignedUp) throw new DomainError('ALREADY_SIGNED_UP');
    const r = registration.snapshot();
    const { version } = event.snapshot();
    await this.registrations.insert(tx, registration);
    await this.events.update(tx, event);
    await this.outbox.append(tx, {
      type: r.status === 'CONFIRMED' ? 'RegistrationConfirmed' : 'RegistrationWaitlisted',
      aggregateType: 'registration',
      aggregateId: r.id,
      data: { eventId: p.eventId, userId: p.userId },
      aggregateVersion: version,
      correlationId: p.requestId,
    });
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'REGISTRATION_ADD',
      targetType: 'registration',
      targetId: r.id,
      before: null,
      after: { eventId: p.eventId, userId: p.userId, status: r.status },
      requestId: p.requestId,
    });
    tx.afterCommit(async () => {
      await this.cache.raiseFloor(`event:${p.eventId}`, version);
    });
    return { registrationId: r.id, status: r.status as AddRegistrationResult['status'], version };
  }
}
