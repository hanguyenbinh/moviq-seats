import { IdGenerator } from '../../shared/application/id-generator';
import { OutboxWriter } from '../../shared/application/outbox';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { candidateBudget, Event, PromoteOutcome } from '../domain/event';
import { Registration } from '../domain/registration';
import { PromotionReason, RegistrationRepository } from './registration.repository';

/** Shared by "free a seat", the sweeper and capacity increase (R§6 promote(n)). */
export class PromoteService {
  constructor(
    private readonly registrations: RegistrationRepository,
    private readonly outbox: OutboxWriter,
    private readonly ids: IdGenerator,
  ) {}

  /** The waitlist head by seq within the row budget; read under the event lock, before the user lock batch (R§4). */
  candidates(scope: ReadScope, eventId: string, n: number): Promise<Registration[]> {
    return this.registrations.waitlistHead(scope, eventId, candidateBudget(n));
  }

  /** Writes the walked rows, one promotion row per promoted row, and their outbox events with the event's new version. */
  async apply(
    tx: Tx,
    { event, out, reason, freedBy, requestId }: { event: Event; out: PromoteOutcome; reason: PromotionReason; freedBy: string | null; requestId: string },
  ): Promise<void> {
    const { id: eventId, version } = event.snapshot();
    for (const r of [...out.removed, ...out.promoted]) await this.registrations.save(tx, r);
    if (out.promoted.length) {
      await this.registrations.addPromotions(
        tx,
        out.promoted.map((r) => ({ id: this.ids.next(), eventId, registrationId: r.snapshot().id, freedByRegistrationId: freedBy, reason })),
      );
    }
    for (const r of out.removed) {
      const s = r.snapshot();
      await this.outbox.append(tx, {
        type: 'RegistrationCancelled',
        aggregateType: 'registration',
        aggregateId: s.id,
        data: { eventId, userId: s.userId, reason: 'USER_DELETED' },
        aggregateVersion: version,
        correlationId: requestId,
      });
    }
    for (const r of out.promoted) {
      const s = r.snapshot();
      await this.outbox.append(tx, {
        type: 'RegistrationPromoted',
        aggregateType: 'registration',
        aggregateId: s.id,
        data: { eventId, userId: s.userId },
        aggregateVersion: version,
        correlationId: requestId,
      });
    }
  }
}
