import { CommandResult } from '../../../shared/application/command-runner';
import { Tx } from '../../../shared/application/unit-of-work';
import { AdminActor } from '../users/user-batch';
import { CancelEventUseCase } from './cancel-event.use-case';

/** POST /admin/events/bulk-cancel (R§5): each item runs the single route's use case in its own tx. */
export class BulkCancelEventsUseCase {
  constructor(private readonly cancel: CancelEventUseCase) {}

  item(ctx: { actor: AdminActor; requestId: string }): (id: string, tx: Tx) => Promise<CommandResult> {
    return async (id, tx) => {
      await this.cancel.execute(tx, { id, ...ctx });
      return { status: 200, stored: { id } };
    };
  }
}
