import { Tx } from '../../shared/application/unit-of-work';
import { FreeSeatService } from './free-seat.service';

/** DELETE /events/:id/registrations/me (US5, FR-011): "free a seat" for the caller's own spot, reason CANCEL. */
export class CancelRegistrationUseCase {
  constructor(private readonly freeSeat: FreeSeatService) {}

  async execute(
    tx: Tx,
    { eventId, user, requestId }: { eventId: string; user: { id: string; tokenVersion: number }; requestId: string },
  ): Promise<{ promotedRegistrationId: string | null; version: number }> {
    const r = await this.freeSeat.freeSeat(tx, {
      eventId,
      find: { userId: user.id },
      by: 'SELF',
      byUserId: null,
      actor: user,
      reason: 'CANCEL',
      requestId,
    });
    return { promotedRegistrationId: r.promotedRegistrationIds[0] ?? null, version: r.version };
  }
}
