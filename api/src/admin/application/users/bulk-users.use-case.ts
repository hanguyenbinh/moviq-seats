import { CommandResult } from '../../../shared/application/command-runner';
import { Tx } from '../../../shared/application/unit-of-work';
import { DeleteUserUseCase } from './delete-user.use-case';
import { DisableUserUseCase } from './disable-user.use-case';
import { EnableUserUseCase } from './enable-user.use-case';
import { AdminActor } from './user-batch';

export type BulkUserAction = 'disable' | 'enable' | 'delete';

/** POST /admin/users/bulk (R§5): each item runs the single route's use case in its own tx. */
export class BulkUsersUseCase {
  constructor(
    private readonly disable: DisableUserUseCase,
    private readonly enable: EnableUserUseCase,
    private readonly remove: DeleteUserUseCase,
  ) {}

  item(action: BulkUserAction, ctx: { actor: AdminActor; requestId: string }): (id: string, tx: Tx) => Promise<CommandResult> {
    return async (id, tx) => {
      const p = { id, ...ctx };
      if (action === 'disable') await this.disable.execute(tx, p);
      else if (action === 'enable') await this.enable.execute(tx, p);
      else await this.remove.execute(tx, p);
      return { status: action === 'delete' ? 202 : 200, stored: { id } };
    };
  }
}
