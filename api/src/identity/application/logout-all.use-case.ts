import { OutboxWriter } from '../../shared/application/outbox';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { AuthCache } from './auth-cache';
import { UserRepository } from './user.repository';

/** POST /me/logout-all (R§10): token_version + 1 revokes every token. */
export class LogoutAllUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly outbox: OutboxWriter,
    private readonly authCache: AuthCache,
  ) {}

  async execute({ userId, requestId }: { userId: string; requestId: string }): Promise<void> {
    await this.uow.write(async (tx) => {
      await tx.lockUserSet([userId], 'update');
      const u = await this.users.findById(tx, userId);
      if (!u) throw new DomainError('UNAUTHENTICATED');
      u.revokeTokens();
      await this.users.save(tx, u);
      const s = u.snapshot();
      await this.outbox.append(tx, {
        type: 'UserUpdated',
        aggregateType: 'user',
        aggregateId: s.id,
        data: {},
        aggregateVersion: s.version,
        correlationId: requestId,
      });
      tx.afterCommit(() => this.authCache.invalidate(s.id, s.version));
    });
  }
}
