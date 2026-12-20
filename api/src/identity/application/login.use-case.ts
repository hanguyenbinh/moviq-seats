import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { LoginThrottle } from './login-throttle';
import { PasswordHasher } from './password-hasher';
import { AuthResult } from './register.use-case';
import { TokenIssuer } from './token-issuer';
import { UserRepository } from './user.repository';

export interface LoginInput {
  email: string;
  password: string;
  ip: string;
}

export interface LoginResult extends AuthResult {
  mustChangePassword: boolean;
}

export interface LoginOptions {
  /** A real hash of the configured algorithm, verified for unknown emails (same timing, R§10). */
  dummyHash: string;
  delay: (ms: number) => Promise<void>;
}

/** POST /auth/login (FR-002, R§10). */
export class LoginUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenIssuer,
    private readonly throttle: LoginThrottle,
    private readonly opts: LoginOptions,
  ) {}

  async execute({ email, password, ip }: LoginInput): Promise<LoginResult> {
    // Locked (ip, email) → refused even with a correct password (R§10, documented).
    // The attempt is reserved atomically before the verify: a parallel burst cannot pass a check-then-record gap.
    const lockedFor = await this.throttle.reserveAttempt(ip, email);
    if (lockedFor > 0) throw new DomainError('TOO_MANY_ATTEMPTS', { retryAfter: lockedFor });
    let counted = false; // true once the attempt is a recorded failure or was reset by a success
    try {
      if (await this.throttle.emailSlowed(email)) await this.opts.delay(1000);
      const user = await this.users.findByEmail(this.uow.read(), email);
      const s = user?.snapshot();
      // Unknown and DELETED users verify the dummy hash: same body, same bcrypt timing (R§10).
      const known = s !== undefined && s.status !== 'DELETED';
      const ok = await this.hasher.verify(password, known ? s.passwordHash : this.opts.dummyHash);
      if (!known || !ok) {
        counted = true;
        await this.throttle.recordFailure(ip, email);
        throw new DomainError('INVALID_CREDENTIALS');
      }
      if (s.status === 'DISABLED') throw new DomainError('ACCOUNT_DISABLED');
      counted = true;
      await this.throttle.reset(ip, email);
      const token = await this.tokens.issue({ sub: s.id, role: s.role, tv: s.tokenVersion });
      return { token, user: user!.toAccount(), mustChangePassword: s.mustChangePassword };
    } finally {
      if (!counted) await this.throttle.releaseAttempt(ip, email);
    }
  }
}
