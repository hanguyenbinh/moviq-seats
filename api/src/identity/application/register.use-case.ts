import { IdGenerator } from '../../shared/application/id-generator';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { Account, Locale, User, validateRegistration } from '../domain/user';
import { PasswordHasher } from './password-hasher';
import { TokenIssuer } from './token-issuer';
import { UserRepository } from './user.repository';

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  locale?: Locale;
}

export interface AuthResult {
  token: string;
  user: Account;
}

/** POST /auth/register (FR-001, R§10, R§12). */
export class RegisterUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenIssuer,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: RegisterInput): Promise<AuthResult> {
    const { name, email } = validateRegistration(input);
    // Checked before the slow hash; the unique index on lower(email) decides a race (insert → EMAIL_TAKEN).
    if (await this.users.findByEmail(this.uow.read(), email)) throw new DomainError('EMAIL_TAKEN');
    const passwordHash = await this.hasher.hash(input.password);
    const user = User.create({ id: this.ids.next(), name, email, passwordHash, preferredLocale: input.locale ?? null });
    await this.uow.write((tx) => this.users.insert(tx, user));
    const s = user.snapshot();
    return { token: await this.tokens.issue({ sub: s.id, role: s.role, tv: s.tokenVersion }), user: user.toAccount() };
  }
}
