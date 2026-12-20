import { OutboxWriter } from '../../../shared/application/outbox';
import { Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AuthCache } from '../../../identity/application/auth-cache';
import { UserRepository } from '../../../identity/application/user.repository';
import { ProfilePatch, validateProfile } from '../../../identity/domain/user';
import { Audit } from '../audit';
import { AdminActor, assertNotLastAdmin, lockAdminBatch, readLocked, readTarget } from './user-batch';

/** PATCH /admin/users/:id (R§12 order 404 → 428 → 412 → 409; R§13). */
export class UpdateUserUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly audit: Audit,
    private readonly authCache: AuthCache,
  ) {}

  prepare(patch: ProfilePatch): ProfilePatch {
    return validateProfile(patch);
  }

  async execute(
    tx: Tx,
    p: { id: string; ifMatch: number | undefined; patch: ProfilePatch; actor: AdminActor; requestId: string },
  ): Promise<{ id: string; detailsVersion: number; changed: boolean }> {
    const target = await readTarget(this.uow, this.users, p.id);
    if (p.ifMatch === undefined) throw new DomainError('PRECONDITION_REQUIRED');
    const locked = await lockAdminBatch(tx, this.users, this.uow.read(), {
      actor: p.actor,
      targetId: p.id,
      // The last-admin rule can apply only when an admin's role is edited.
      withAdmins: target.snapshot().role === 'ADMIN' && p.patch.role !== undefined,
      mode: 'update',
    });
    const user = await readLocked(tx, this.users, p.id);
    const before = user.snapshot();
    if (before.detailsVersion !== p.ifMatch) throw new DomainError('VERSION_CONFLICT');
    if (before.status === 'DELETED') throw new DomainError('USER_DELETED');
    const roleChange = p.patch.role !== undefined && p.patch.role !== before.role;
    if (roleChange && p.id === p.actor.id) throw new DomainError('SELF_ACTION');
    if (roleChange && before.role === 'ADMIN') assertNotLastAdmin(locked, p.id);
    if (!user.update(p.patch)) return { id: p.id, detailsVersion: before.detailsVersion, changed: false };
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
      action: 'USER_UPDATE',
      targetType: 'user',
      targetId: after.id,
      before: { name: before.name, email: before.email, role: before.role },
      after: { name: after.name, email: after.email, role: after.role },
      requestId: p.requestId,
    });
    tx.afterCommit(() => this.authCache.invalidate(after.id, after.version));
    return { id: after.id, detailsVersion: after.detailsVersion, changed: true };
  }
}
