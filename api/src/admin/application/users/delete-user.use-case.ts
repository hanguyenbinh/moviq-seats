import { Clock } from '../../../shared/application/clock';
import { IdGenerator } from '../../../shared/application/id-generator';
import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AuthCache } from '../../../identity/application/auth-cache';
import { UserRepository } from '../../../identity/application/user.repository';
import { Audit } from '../audit';
import { AdminActor, assertNotLastAdmin, lockAdminBatch, readLocked, readTarget } from './user-batch';

/** DELETE /admin/users/:id (FR-017, R§7): soft delete; the `user-deletion` consumer frees the spots afterwards. */
export class DeleteUserUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly authCache: AuthCache,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(tx: Tx, p: { id: string; actor: AdminActor; requestId: string }): Promise<{ id: string; changed: boolean }> {
    const target = await readTarget(this.uow, this.users, p.id);
    const locked = await lockAdminBatch(tx, this.users, this.uow.read(), {
      actor: p.actor,
      targetId: p.id,
      withAdmins: target.snapshot().role === 'ADMIN',
      mode: 'update',
    });
    const user = await readLocked(tx, this.users, p.id);
    const before = user.snapshot();
    // Deleting a DELETED user is a success without a change (contracts/api.md, R§13).
    if (before.status === 'DELETED') return { id: p.id, changed: false };
    if (p.id === p.actor.id) throw new DomainError('SELF_ACTION');
    assertNotLastAdmin(locked, p.id);
    // A marker that is no bcrypt hash: nothing can ever verify against it (no bcrypt cost inside the tx, R§4).
    user.delete(this.clock.now(), `!deleted:${this.ids.next()}`);
    await this.users.save(tx, user);
    const after = user.snapshot();
    await this.outbox.append(tx, {
      type: 'UserDeleted',
      aggregateType: 'user',
      aggregateId: after.id,
      data: {},
      aggregateVersion: after.version,
      correlationId: p.requestId,
    });
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'USER_DELETE',
      targetType: 'user',
      targetId: after.id,
      before: { role: before.role, status: before.status },
      after: { status: after.status },
      requestId: p.requestId,
    });
    tx.afterCommit(() => this.authCache.invalidate(after.id, after.version));
    return { id: after.id, changed: true };
  }
}
