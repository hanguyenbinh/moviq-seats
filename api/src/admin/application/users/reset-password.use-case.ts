import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AuthCache } from '../../../identity/application/auth-cache';
import { PasswordHasher } from '../../../identity/application/password-hasher';
import { UserRepository } from '../../../identity/application/user.repository';
import { validatePassword } from '../../../identity/domain/user';
import { Audit } from '../audit';
import { AdminActor, lockAdminBatch, readLocked, readTarget } from './user-batch';

/** POST /admin/users/:id/reset-password (R§10, R§13). */
export class ResetPasswordUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly authCache: AuthCache,
  ) {}

  /** Validates the temporary password (8–72 bytes) and hashes it before the tx (R§4). */
  async prepare(temporaryPassword: string): Promise<string> {
    validatePassword(temporaryPassword, 'temporaryPassword');
    return this.hasher.hash(temporaryPassword);
  }

  async execute(tx: Tx, p: { id: string; passwordHash: string; actor: AdminActor; requestId: string }): Promise<{ id: string }> {
    await readTarget(this.uow, this.users, p.id);
    await lockAdminBatch(tx, this.users, this.uow.read(), { actor: p.actor, targetId: p.id, withAdmins: false, mode: 'update' });
    const user = await readLocked(tx, this.users, p.id);
    if (user.snapshot().status === 'DELETED') throw new DomainError('USER_DELETED');
    if (p.id === p.actor.id) throw new DomainError('SELF_ACTION');
    user.resetPassword(p.passwordHash);
    await this.users.save(tx, user);
    const s = user.snapshot();
    await this.outbox.append(tx, {
      type: 'UserUpdated',
      aggregateType: 'user',
      aggregateId: s.id,
      data: {},
      aggregateVersion: s.version,
      correlationId: p.requestId,
    });
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'USER_RESET_PASSWORD',
      targetType: 'user',
      targetId: s.id,
      before: null,
      after: null,
      requestId: p.requestId,
    });
    tx.afterCommit(() => this.authCache.invalidate(s.id, s.version));
    return { id: s.id };
  }
}
