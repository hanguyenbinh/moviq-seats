import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AuthCache } from '../../../identity/application/auth-cache';
import { UserRepository } from '../../../identity/application/user.repository';
import { Audit } from '../audit';
import { AdminActor, lockAdminBatch, readLocked, readTarget } from './user-batch';

export interface EnableUserResult {
  id: string;
  status: 'ACTIVE';
  changed: boolean;
}

/** POST /admin/users/:id/enable (R§13). */
export class EnableUserUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly authCache: AuthCache,
  ) {}

  async execute(tx: Tx, p: { id: string; actor: AdminActor; requestId: string }): Promise<EnableUserResult> {
    await readTarget(this.uow, this.users, p.id);
    await lockAdminBatch(tx, this.users, this.uow.read(), { actor: p.actor, targetId: p.id, withAdmins: false, mode: 'update' });
    const user = await readLocked(tx, this.users, p.id);
    const before = user.snapshot();
    if (before.status === 'DELETED') throw new DomainError('USER_DELETED');
    if (before.status === 'ACTIVE') return { id: p.id, status: 'ACTIVE', changed: false };
    user.enable();
    await this.users.save(tx, user);
    const after = user.snapshot();
    await this.outbox.append(tx, {
      type: 'UserUpdated',
      aggregateType: 'user',
      aggregateId: after.id,
      data: {},
      aggregateVersion: after.version,
      correlationId: p.requestId,
    });
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'USER_ENABLE',
      targetType: 'user',
      targetId: after.id,
      before: { status: before.status },
      after: { status: after.status },
      requestId: p.requestId,
    });
    tx.afterCommit(() => this.authCache.invalidate(after.id, after.version));
    return { id: after.id, status: 'ACTIVE', changed: true };
  }
}
