import { DomainError } from '../../shared/domain/domain-error';
import { emailKey, User, validatePassword, validateRegistration } from './user';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe('VALIDATION_FAILED');
    return (e as DomainError).fields ?? [];
  }
  throw new Error('expected VALIDATION_FAILED');
};

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).code;
  }
  throw new Error('expected a DomainError');
};

const newUser = () =>
  User.create({ id: 'u1', name: 'Lan', email: 'Lan@Example.com', passwordHash: 'h', preferredLocale: null });

/** T042: user rules (data-model.md app_user, R§10, R§12). */
describe('User', () => {
  it('happy: create → ACTIVE USER, token_version 1, versions 1, must_change_password false', () => {
    const u = newUser();
    expect(u.snapshot()).toMatchObject({
      id: 'u1',
      name: 'Lan',
      email: 'Lan@Example.com',
      role: 'USER',
      status: 'ACTIVE',
      tokenVersion: 1,
      mustChangePassword: false,
      preferredLocale: null,
      detailsVersion: 1,
      version: 1,
      deletedAt: null,
    });
  });

  it('happy: registration input is trimmed (name and email)', () => {
    expect(validateRegistration({ name: '  Lan  ', email: ' lan@example.com ', password: 'password1' })).toEqual({
      name: 'Lan',
      email: 'lan@example.com',
    });
  });

  it('validation: name 1–100 after trimming', () => {
    expect(fieldsOf(() => validateRegistration({ name: '   ', email: 'a@b.co', password: 'password1' }))).toEqual([
      { field: 'name', rule: 'minLength', params: { min: 1 } },
    ]);
    expect(fieldsOf(() => validateRegistration({ name: 'x'.repeat(101), email: 'a@b.co', password: 'password1' }))).toEqual([
      { field: 'name', rule: 'maxLength', params: { max: 100 } },
    ]);
    expect(validateRegistration({ name: 'x'.repeat(100), email: 'a@b.co', password: 'password1' }).name).toHaveLength(100);
  });

  it('validation: email ≤ 254 chars and a basic format', () => {
    const long = `${'a'.repeat(245)}@example.co`; // 256 chars
    expect(fieldsOf(() => validateRegistration({ name: 'Lan', email: long, password: 'password1' }))).toEqual([
      { field: 'email', rule: 'maxLength', params: { max: 254 } },
    ]);
    for (const bad of ['plain', 'a@b', 'a b@c.co', '@b.co']) {
      expect(fieldsOf(() => validateRegistration({ name: 'Lan', email: bad, password: 'password1' }))).toEqual([
        { field: 'email', rule: 'email', params: {} },
      ]);
    }
    const max = `${'a'.repeat(243)}@example.co`; // 254 chars
    expect(validateRegistration({ name: 'Lan', email: max, password: 'password1' }).email).toHaveLength(254);
  });

  it('validation: every bad field is reported in one error', () => {
    expect(fieldsOf(() => validateRegistration({ name: '', email: 'x', password: 'short' })).map((f) => f.field)).toEqual([
      'name',
      'email',
      'password',
    ]);
  });

  it('validation: password 7 bytes rejected, 8 accepted', () => {
    expect(fieldsOf(() => validatePassword('1234567'))).toEqual([{ field: 'password', rule: 'minLength', params: { min: 8 } }]);
    expect(() => validatePassword('12345678')).not.toThrow();
  });

  it('validation: password 73 bytes rejected; 72 bytes of multibyte letters accepted (bytes, not letters)', () => {
    expect(fieldsOf(() => validatePassword('a'.repeat(73)))).toEqual([
      { field: 'password', rule: 'passwordBytes', params: { max: 72 } },
    ]);
    const viet = 'ệ'.repeat(24); // 24 letters × 3 bytes = 72 bytes
    expect(Buffer.byteLength(viet, 'utf8')).toBe(72);
    expect(() => validatePassword(viet)).not.toThrow();
    expect(fieldsOf(() => validatePassword(`${viet}a`))[0].rule).toBe('passwordBytes');
  });

  it('edge: the field name of a password error can be set (newPassword on change)', () => {
    expect(fieldsOf(() => validatePassword('1', 'newPassword'))[0].field).toBe('newPassword');
  });

  it('edge: email is case-insensitive (one key for any case and surrounding spaces)', () => {
    expect(emailKey(' Lan@Example.COM ')).toBe(emailKey('lan@example.com'));
    expect(emailKey('lan@example.com')).toBe('lan@example.com');
  });

  it('happy: changePassword → new hash, token_version + 1, must_change_password cleared, version + 1, details unchanged', () => {
    const u = User.restore({ ...newUser().snapshot(), mustChangePassword: true });
    u.changePassword('h2');
    expect(u.snapshot()).toMatchObject({
      passwordHash: 'h2',
      tokenVersion: 2,
      mustChangePassword: false,
      version: 2,
      detailsVersion: 1,
    });
  });

  it('happy: revokeTokens → token_version + 1 and version + 1', () => {
    const u = newUser();
    u.revokeTokens();
    expect(u.snapshot()).toMatchObject({ tokenVersion: 2, version: 2, detailsVersion: 1 });
  });

  it('happy: setPreferredLocale → version + 1, details_version unchanged, token_version unchanged', () => {
    const u = newUser();
    u.setPreferredLocale('vi');
    expect(u.snapshot()).toMatchObject({ preferredLocale: 'vi', version: 2, detailsVersion: 1, tokenVersion: 1 });
  });

  it('edge: disable → DISABLED with token_version + 1 (R§10)', () => {
    const u = newUser();
    u.disable();
    expect(u.snapshot()).toMatchObject({ status: 'DISABLED', tokenVersion: 2, version: 2 });
  });

  it('edge: delete → DELETED, anonymised name and email, token_version + 1, deleted_at set', () => {
    const u = User.restore({ ...newUser().snapshot(), status: 'DISABLED' });
    const at = new Date('2026-12-19T10:00:00.000Z');
    u.delete(at, 'random-hash');
    expect(u.snapshot()).toMatchObject({
      status: 'DELETED',
      name: 'Deleted user',
      email: 'deleted+u1@invalid',
      passwordHash: 'random-hash',
      tokenVersion: 2,
      deletedAt: at,
    });
  });

  it('negative: DELETED is final — every later change → USER_DELETED', () => {
    const u = newUser();
    u.delete(new Date(), 'r');
    expect(codeOf(() => u.changePassword('x'))).toBe('USER_DELETED');
    expect(codeOf(() => u.revokeTokens())).toBe('USER_DELETED');
    expect(codeOf(() => u.setPreferredLocale('en'))).toBe('USER_DELETED');
    expect(codeOf(() => u.disable())).toBe('USER_DELETED');
    expect(codeOf(() => u.delete(new Date(), 'r'))).toBe('USER_DELETED');
    expect(u.snapshot().tokenVersion).toBe(2);
  });

  it('happy: toAccount hides the password hash and the internal versions', () => {
    expect(newUser().toAccount()).toEqual({
      id: 'u1',
      name: 'Lan',
      email: 'Lan@Example.com',
      role: 'USER',
      preferredLocale: null,
    });
  });
});
