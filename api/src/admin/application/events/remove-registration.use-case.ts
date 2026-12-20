import { Tx } from '../../../shared/application/unit-of-work';
import { FreeSeatService } from '../../../events/application/free-seat.service';
import { RegistrationRepository } from '../../../events/application/registration.repository';
import { Audit } from '../audit';
import { AdminActor } from '../users/user-batch';

/** DELETE /admin/events/:id/registrations/:registrationId (R§6 admin remove attendee): "free a seat" by ADMIN. */
export class RemoveRegistrationUseCase {
  constructor(
    private readonly freeSeat: FreeSeatService,
    private readonly registrations: RegistrationRepository,
    private readonly audit: Audit,
  ) {}

  async execute(
    tx: Tx,
    p: { eventId: string; registrationId: string; actor: AdminActor; requestId: string },
  ): Promise<{ promotedUserId: string | null; version: number }> {
    const r = await this.freeSeat.freeSeat(tx, {
      eventId: p.eventId,
      find: { registrationId: p.registrationId },
      by: 'ADMIN',
      byUserId: p.actor.id,
      actor: { id: p.actor.id, tokenVersion: p.actor.tokenVersion, role: 'ADMIN' },
      reason: 'ADMIN_REMOVE',
      requestId: p.requestId,
    });
    const promotedId = r.promotedRegistrationIds[0];
    const promoted = promotedId ? await this.registrations.findById(tx, promotedId) : null;
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'REGISTRATION_REMOVE',
      targetType: 'registration',
      targetId: r.cancelledRegistrationId,
      before: { eventId: p.eventId, userId: r.cancelledUserId, status: r.cancelledStatus },
      after: { status: 'CANCELLED' },
      requestId: p.requestId,
    });
    return { promotedUserId: promoted ? promoted.snapshot().userId : null, version: r.version };
  }
}
