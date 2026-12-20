import { CommandResult } from '../../../shared/application/command-runner';
import { Tx } from '../../../shared/application/unit-of-work';
import { AdminActor } from '../users/user-batch';
import { RemoveRegistrationUseCase } from './remove-registration.use-case';

/** POST /admin/events/:id/registrations/bulk-remove (R§5): each item runs the single route's use case in its own tx. */
export class BulkRemoveRegistrationsUseCase {
  constructor(private readonly remove: RemoveRegistrationUseCase) {}

  item(eventId: string, ctx: { actor: AdminActor; requestId: string }): (registrationId: string, tx: Tx) => Promise<CommandResult> {
    return async (registrationId, tx) => {
      await this.remove.execute(tx, { eventId, registrationId, ...ctx });
      return { status: 200, stored: { id: registrationId } };
    };
  }
}
