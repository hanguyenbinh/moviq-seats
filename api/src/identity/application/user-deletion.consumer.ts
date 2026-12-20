import { FreeSeatService } from '../../events/application/free-seat.service';
import { RegistrationRepository } from '../../events/application/registration.repository';
import { Clock } from '../../shared/application/clock';
import { Consumer, DeliveredEvent } from '../../shared/application/outbox';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { isDomainError } from '../../shared/domain/domain-error';

/** Rows handled per dispatch; a dispatch must finish within 30 s (R§7). */
const PAGE = 50;
/** A row whose event started or was cancelled since the page was read, or whose spot is gone: nothing left to free. */
const SKIPPED = new Set(['EVENT_STARTED', 'EVENT_CANCELLED', 'NOT_SIGNED_UP']);

/**
 * `user-deletion` (R§7, FR-017): after `UserDeleted`, frees the user's CONFIRMED / WAITLISTED spots on events that have not
 * started, 50 rows per dispatch (then "continue"), one tx per row through "free a seat" (the start is re-checked under the
 * event lock). Spots on started events stay. Idempotent: a redelivery finds the rows CANCELLED. Dead after 24 h of failure.
 */
export class UserDeletionConsumer implements Consumer {
  readonly name = 'user-deletion';
  readonly deadRule = 'duration' as const;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly registrations: RegistrationRepository,
    private readonly freeSeat: FreeSeatService,
    private readonly clock: Clock,
  ) {}

  async handle(event: DeliveredEvent): Promise<'done' | 'continue'> {
    if (event.type !== 'UserDeleted') return 'done';
    const userId = event.aggregateId;
    const page = await this.registrations.listOpenOfUser(this.uow.read(), userId, this.clock.now(), PAGE);
    for (const row of page) {
      try {
        await this.uow.write((tx) =>
          this.freeSeat.freeSeat(tx, {
            eventId: row.snapshot().eventId,
            find: { userId },
            by: 'USER_DELETED',
            byUserId: null,
            actor: null,
            reason: 'USER_DELETED',
            requestId: event.payload.meta.correlationId,
          }),
        );
      } catch (e) {
        if (!(isDomainError(e) && SKIPPED.has(e.code))) throw e;
      }
    }
    return page.length === PAGE ? 'continue' : 'done';
  }
}
