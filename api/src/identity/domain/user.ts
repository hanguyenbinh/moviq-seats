import { DomainError, FieldError } from '../../shared/domain/domain-error';

export type Role = 'USER' | 'ADMIN';
export type Status = 'ACTIVE' | 'DISABLED' | 'DELETED';
export type Locale = 'en' | 'vi';

export interface UserState {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  status: Status;
  tokenVersion: number;
  mustChangePassword: boolean;
  preferredLocale: Locale | null;
  detailsVersion: number;
  version: number;
  deletedAt: Date | null;
}

/** `user` of contracts/api.md: `{id,name,email,role,preferredLocale}`. */
export interface Account {
  id: string;
  name: string;
  email: string;
  role: Role;
  preferredLocale: Locale | null;
}

export type { FieldError };

const NAME_MAX = 100;
const EMAIL_MAX = 254;
const PASSWORD_MIN_BYTES = 8;
const PASSWORD_MAX_BYTES = 72;
/** Basic RFC 5322 shape (R§12): one `@`, no spaces, a dot in the domain. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** The key `lower(email)` is unique on (data-model.md app_user). */
export function emailKey(email: string): string {
  return email.trim().toLowerCase();
}

function passwordErrors(plain: string, field: string): FieldError[] {
  const bytes = utf8Bytes(plain);
  if (bytes < PASSWORD_MIN_BYTES) return [{ field, rule: 'minLength', params: { min: PASSWORD_MIN_BYTES } }];
  if (bytes > PASSWORD_MAX_BYTES) return [{ field, rule: 'passwordBytes', params: { max: PASSWORD_MAX_BYTES } }];
  return [];
}

/** Password 8–72 bytes UTF-8 (R§10, R§12; bcrypt reads at most 72 bytes). */
export function validatePassword(plain: string, field = 'password'): void {
  const errors = passwordErrors(plain, field);
  if (errors.length) throw new DomainError('VALIDATION_FAILED', {}, errors);
}

/** Name 1–100 trimmed, email ≤ 254 and basic format, password 8–72 bytes; every bad field in one error (R§12). */
export function validateRegistration(input: { name: string; email: string; password: string }): { name: string; email: string } {
  const name = input.name.trim();
  const email = input.email.trim();
  const errors: FieldError[] = [];
  if (name.length < 1) errors.push({ field: 'name', rule: 'minLength', params: { min: 1 } });
  else if (name.length > NAME_MAX) errors.push({ field: 'name', rule: 'maxLength', params: { max: NAME_MAX } });
  if (email.length > EMAIL_MAX) errors.push({ field: 'email', rule: 'maxLength', params: { max: EMAIL_MAX } });
  else if (!EMAIL_SHAPE.test(email)) errors.push({ field: 'email', rule: 'email', params: {} });
  errors.push(...passwordErrors(input.password, 'password'));
  if (errors.length) throw new DomainError('VALIDATION_FAILED', {}, errors);
  return { name, email };
}

export interface ProfilePatch {
  name?: string;
  email?: string;
  role?: Role;
}

/** Admin PATCH body (R§12, R§13): at least one field; name 1–100 trimmed; email ≤ 254 and basic format. */
export function validateProfile(input: ProfilePatch): ProfilePatch {
  const out: ProfilePatch = {};
  const errors: FieldError[] = [];
  if (input.name === undefined && input.email === undefined && input.role === undefined) {
    throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'body', rule: 'atLeastOneField', params: {} }]);
  }
  if (input.name !== undefined) {
    out.name = input.name.trim();
    if (out.name.length < 1) errors.push({ field: 'name', rule: 'minLength', params: { min: 1 } });
    else if (out.name.length > NAME_MAX) errors.push({ field: 'name', rule: 'maxLength', params: { max: NAME_MAX } });
  }
  if (input.email !== undefined) {
    out.email = input.email.trim();
    if (out.email.length > EMAIL_MAX) errors.push({ field: 'email', rule: 'maxLength', params: { max: EMAIL_MAX } });
    else if (!EMAIL_SHAPE.test(out.email)) errors.push({ field: 'email', rule: 'email', params: {} });
  }
  if (input.role !== undefined) out.role = input.role;
  if (errors.length) throw new DomainError('VALIDATION_FAILED', {}, errors);
  return out;
}

/**
 * Account aggregate (data-model.md app_user). `version` + 1 on every change; `token_version` + 1 on the changes that
 * revoke tokens (R§10); `details_version` only on name / email / role (R§13). DELETED is final.
 */
export class User {
  private constructor(private state: UserState) {}

  static create(p: { id: string; name: string; email: string; passwordHash: string; preferredLocale: Locale | null }): User {
    return new User({
      id: p.id,
      name: p.name,
      email: p.email,
      passwordHash: p.passwordHash,
      role: 'USER',
      status: 'ACTIVE',
      tokenVersion: 1,
      mustChangePassword: false,
      preferredLocale: p.preferredLocale,
      detailsVersion: 1,
      version: 1,
      deletedAt: null,
    });
  }

  /** Admin create (R§13): chosen role, `must_change_password` true (R§10). */
  static createByAdmin(p: { id: string; name: string; email: string; passwordHash: string; role: Role }): User {
    return new User({
      id: p.id,
      name: p.name,
      email: p.email,
      passwordHash: p.passwordHash,
      role: p.role,
      status: 'ACTIVE',
      tokenVersion: 1,
      mustChangePassword: true,
      preferredLocale: null,
      detailsVersion: 1,
      version: 1,
      deletedAt: null,
    });
  }

  static restore(state: UserState): User {
    return new User({ ...state });
  }

  snapshot(): UserState {
    return { ...this.state };
  }

  toAccount(): Account {
    const { id, name, email, role, preferredLocale } = this.state;
    return { id, name, email, role, preferredLocale };
  }

  changePassword(hash: string): void {
    this.mutate((s) => {
      s.passwordHash = hash;
      s.mustChangePassword = false;
      s.tokenVersion += 1;
    });
  }

  revokeTokens(): void {
    this.mutate((s) => {
      s.tokenVersion += 1;
    });
  }

  setPreferredLocale(locale: Locale): void {
    this.mutate((s) => {
      s.preferredLocale = locale;
    });
  }

  disable(): void {
    this.mutate((s) => {
      s.status = 'DISABLED';
      s.tokenVersion += 1;
    });
  }

  /** Also revokes tokens (tasks.md T091: disable / enable / reset / role change revoke tokens). */
  enable(): void {
    this.mutate((s) => {
      s.status = 'ACTIVE';
      s.tokenVersion += 1;
    });
  }

  /** Admin reset (R§10): new hash, `must_change_password` true, token_version + 1. */
  resetPassword(hash: string): void {
    this.mutate((s) => {
      s.passwordHash = hash;
      s.mustChangePassword = true;
      s.tokenVersion += 1;
    });
  }

  /** name / email / role (R§13): `details_version` + 1 and `version` + 1 when something differs; role change revokes tokens. */
  update(patch: ProfilePatch): boolean {
    if (this.state.status === 'DELETED') throw new DomainError('USER_DELETED');
    const s = this.state;
    const nameChanged = patch.name !== undefined && patch.name !== s.name;
    const emailChanged = patch.email !== undefined && patch.email !== s.email;
    const roleChanged = patch.role !== undefined && patch.role !== s.role;
    if (!nameChanged && !emailChanged && !roleChanged) return false;
    this.mutate((st) => {
      if (nameChanged) st.name = patch.name!;
      if (emailChanged) st.email = patch.email!;
      if (roleChanged) {
        st.role = patch.role!;
        st.tokenVersion += 1;
      }
      st.detailsVersion += 1;
    });
    return true;
  }

  /** Soft delete with anonymised name and email (FR-017; data-model.md). */
  delete(at: Date, randomHash: string): void {
    this.mutate((s) => {
      s.status = 'DELETED';
      s.name = 'Deleted user';
      s.email = `deleted+${s.id}@invalid`;
      s.passwordHash = randomHash;
      s.tokenVersion += 1;
      s.deletedAt = at;
    });
  }

  private mutate(change: (s: UserState) => void): void {
    if (this.state.status === 'DELETED') throw new DomainError('USER_DELETED');
    change(this.state);
    this.state.version += 1;
  }
}
