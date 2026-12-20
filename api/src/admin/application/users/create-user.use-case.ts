import { IdGenerator } from '../../../shared/application/id-generator';
import { Tx } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { PasswordHasher } from '../../../identity/application/password-hasher';
import { UserRepository } from '../../../identity/application/user.repository';
import { Role, User, validateRegistration } from '../../../identity/domain/user';
import { Audit } from '../audit';
import { AdminActor, lockAdminBatch } from './user-batch';

export interface NewUserInput {
  name: string;
  email: string;
  role: Role;
  temporaryPassword: string;
}

/** Validated, trimmed and hashed (bcrypt runs before the tx, R§4). */
export interface NewUserDraft {
  name: string;
  email: string;
  role: Role;
  passwordHash: string;
}

/** POST /admin/users (R§10, R§13): temporary password, `must_change_password`. */
export class CreateUserUseCase {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly audit: Audit,
    private readonly ids: IdGenerator,
  ) {}

  async prepare(input: NewUserInput): Promise<NewUserDraft> {
    let valid: { name: string; email: string };
    try {
      valid = validateRegistration({ name: input.name, email: input.email, password: input.temporaryPassword });
    } catch (e) {
      const err = e as DomainError; // validateRegistration throws only DomainError
      // The shared rule names the field `password`; this body calls it `temporaryPassword`.
      throw new DomainError(
        err.code,
        err.params,
        err.fields?.map((f) => (f.field === 'password' ? { ...f, field: 'temporaryPassword' } : f)),
      );
    }
    return { ...valid, role: input.role, passwordHash: await this.hasher.hash(input.temporaryPassword) };
  }

  async execute(tx: Tx, p: { draft: NewUserDraft; actor: AdminActor; requestId: string }): Promise<{ id: string }> {
    // No existing row is written: the actor is locked FOR SHARE (R§4).
    await lockAdminBatch(tx, this.users, tx, { actor: p.actor, withAdmins: false, mode: 'share' });
    const user = User.createByAdmin({ id: this.ids.next(), ...p.draft });
    await this.users.insert(tx, user);
    const s = user.snapshot();
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'USER_CREATE',
      targetType: 'user',
      targetId: s.id,
      before: null,
      after: { name: s.name, email: s.email, role: s.role, status: s.status },
      requestId: p.requestId,
    });
    return { id: s.id };
  }
}
