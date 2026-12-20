import { lockWithActor } from '../../shared/application/actor-check';
import { CachePort } from '../../shared/application/cache';
import { Clock } from '../../shared/application/clock';
import { IdGenerator } from '../../shared/application/id-generator';
import { OutboxWriter } from '../../shared/application/outbox';
import { Tx } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { EventRepository } from './event.repository';
import { RegistrationRepository } from './registration.repository';

export interface SignUpResult {
  alreadySignedUp: boolean;
  registrationId: string;
  status: 'CONFIRMED' | 'WAITLISTED';
  version: number;
}

/**
 * POST /events/:id/registrations (US4), run inside the CommandRunner's effect tx after admission and the claim (R§3).
 * Lock order (R§4): event row → the caller in one FOR SHARE batch (actor re-check); then the sign-up rule (R§6).
 */
export class SignUpUseCase {
  constructor(
    private readonly events: EventRepository,
    private readonly registrations: RegistrationRepository,
    private readonly outbox: OutboxWriter,
    private readonly cache: CachePort,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(
    tx: Tx,
    { eventId, user, requestId }: { eventId: string; user: { id: string; tokenVersion: number }; requestId: string },
  ): Promise<SignUpResult> {
    await tx.lockEvents([eventId]);
    const event = await this.events.findById(tx, eventId);
    if (!event) throw new DomainError('NOT_FOUND');
    // R§6 check order before any user lock: cancelled → started.
    event.assertOpen(this.clock.now());
    await lockWithActor(tx, user, [], 'share');
    // The lock may have waited: "started" is decided on the write, so the clock is read again (R§6).
    const now = this.clock.now();

    const active = await this.registrations.findActive(tx, eventId, user.id);
    const { alreadySignedUp, registration } = event.signUp({ registrationId: this.ids.next(), userId: user.id, now, active });
    const r = registration.snapshot();
    const version = event.snapshot().version;
    const result: SignUpResult = { alreadySignedUp, registrationId: r.id, status: r.status as SignUpResult['status'], version };
    if (alreadySignedUp) return result;

    await this.registrations.insert(tx, registration);
    await this.events.update(tx, event);
    await this.outbox.append(tx, {
      type: r.status === 'CONFIRMED' ? 'RegistrationConfirmed' : 'RegistrationWaitlisted',
      aggregateType: 'registration',
      aggregateId: r.id,
      data: { eventId, userId: user.id },
      aggregateVersion: version,
      correlationId: requestId,
    });
    // R§9 write path: raise the summary floor after commit (the cache-invalidator repeats it).
    tx.afterCommit(async () => {
      await this.cache.raiseFloor(`event:${eventId}`, version);
    });
    return result;
  }
}
