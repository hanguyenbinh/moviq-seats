import { OutboxWriter } from '../../shared/application/outbox';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { validatePassword } from '../domain/user';
import { AuthCache } from './auth-cache';
import { LoginThrottle } from './login-throttle';
import { PasswordHasher } from './password-hasher';
import { TokenIssuer } from './token-issuer';
import { UserRepository } from './user.repository';

export interface ChangePasswordInput {
  userId: string;
  currentPassword: string;
  newPassword: string;
  requestId: string;
}

/** POST /me/password (R§10): new token, other tokens revoked, must_change_password cleared. */
export class ChangePasswordUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenIssuer,
    private readonly throttle: LoginThrottle,
    private readonly outbox: OutboxWriter,
    private readonly authCache: AuthCache,
  ) {}

  async execute({ userId, currentPassword, newPassword, requestId }: ChangePasswordInput): Promise<{ token: string }> {
    validatePassword(newPassword, 'newPassword');
    // Reserve the attempt atomically before the verify: a parallel burst cannot pass a check-then-record gap (R§10).
    const lockedFor = await this.throttle.reservePasswordAttempt(userId);
    if (lockedFor > 0) throw new DomainError('TOO_MANY_ATTEMPTS', { retryAfter: lockedFor });
    let failed = false;
    let checkedHash: string;
    try {
      const current = await this.users.findById(this.uow.read(), userId);
      if (!current) throw new DomainError('UNAUTHENTICATED');
      checkedHash = current.snapshot().passwordHash;
      failed = !(await this.hasher.verify(currentPassword, checkedHash));
    } finally {
      // Only a wrong current password stays counted.
      if (!failed) await this.throttle.releasePasswordAttempt(userId);
    }
    if (failed) throw new DomainError('INVALID_CURRENT_PASSWORD');
    // bcrypt runs before the tx; the tx only locks, re-reads and writes (R§4).
    const newHash = await this.hasher.hash(newPassword);
    const user = await this.uow.write(async (tx) => {
      await tx.lockUserSet([userId], 'update');
      const u = await this.users.findById(tx, userId);
      if (!u) throw new DomainError('UNAUTHENTICATED');
      // Another change won the race: the password checked above is no longer the current one.
      if (u.snapshot().passwordHash !== checkedHash) throw new DomainError('INVALID_CURRENT_PASSWORD');
      u.changePassword(newHash);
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
      return u;
    });
    const s = user.snapshot();
    return { token: await this.tokens.issue({ sub: s.id, role: s.role, tv: s.tokenVersion }) };
  }
}
