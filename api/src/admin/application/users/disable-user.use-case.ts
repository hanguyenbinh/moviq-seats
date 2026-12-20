import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AuthCache } from '../../../identity/application/auth-cache';
import { UserRepository } from '../../../identity/application/user.repository';
import { Audit } from '../audit';
import { AdminActor, assertNotLastAdmin, lockAdminBatch, readLocked, readTarget } from './user-batch';

export interface DisableUserResult {
  id: string;
  status: 'DISABLED';
  changed: boolean;
}

/** POST /admin/users/:id/disable (R§10, R§13). */
export class DisableUserUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly authCache: AuthCache,
  ) {}

  async execute(tx: Tx, p: { id: string; actor: AdminActor; requestId: string }): Promise<DisableUserResult> {
    const target = await readTarget(this.uow, this.users, p.id);
    const locked = await lockAdminBatch(tx, this.users, this.uow.read(), {
      actor: p.actor,
      targetId: p.id,
      withAdmins: target.snapshot().role === 'ADMIN',
      mode: 'update',
    });
    const user = await readLocked(tx, this.users, p.id);
    const before = user.snapshot();
    if (before.status === 'DELETED') throw new DomainError('USER_DELETED');
    // R§13: SELF_ACTION is checked before LAST_ADMIN.
    if (p.id === p.actor.id) throw new DomainError('SELF_ACTION');
    if (before.status === 'DISABLED') return { id: p.id, status: 'DISABLED', changed: false };
    assertNotLastAdmin(locked, p.id);
    user.disable();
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
      action: 'USER_DISABLE',
      targetType: 'user',
      targetId: after.id,
      before: { status: before.status },
      after: { status: after.status },
      requestId: p.requestId,
    });
    tx.afterCommit(() => this.authCache.invalidate(after.id, after.version));
    return { id: after.id, status: 'DISABLED', changed: true };
  }
}
