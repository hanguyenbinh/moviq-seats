import { DomainError } from '../../shared/domain/domain-error';
import { User, validateProfile } from './user';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).code;
  }
  throw new Error('expected a DomainError');
};

const base = () => User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'h', preferredLocale: 'vi' });
const deleted = () => {
  const u = base();
  u.delete(new Date('2026-12-19T10:00:00Z'), 'x');
  return u;
};

/** T088 (domain part): admin-side account rules (data-model.md app_user, R§10, R§13). */
describe('User (admin operations)', () => {
  it('happy: createByAdmin → given role, must_change_password true, token_version 1, versions 1', () => {
    const u = User.createByAdmin({ id: 'a1', name: 'Ann', email: 'ann@example.com', passwordHash: 'h', role: 'ADMIN' });
    expect(u.snapshot()).toMatchObject({
      role: 'ADMIN',
      status: 'ACTIVE',
      mustChangePassword: true,
      tokenVersion: 1,
      detailsVersion: 1,
      version: 1,
      preferredLocale: null,
    });
  });

  it('happy: enable → ACTIVE, version + 1, token_version + 1', () => {
    const u = base();
    u.disable();
    u.enable();
    expect(u.snapshot()).toMatchObject({ status: 'ACTIVE', version: 3, tokenVersion: 3 });
  });

  it('happy: resetPassword → new hash, must_change_password, token_version + 1, details_version unchanged', () => {
    const u = base();
    u.resetPassword('new-hash');
    expect(u.snapshot()).toMatchObject({ passwordHash: 'new-hash', mustChangePassword: true, tokenVersion: 2, version: 2, detailsVersion: 1 });
  });

  it('happy: update name and email → details_version + 1, version + 1, tokens kept', () => {
    const u = base();
    expect(u.update({ name: 'Lan B', email: 'b@example.com' })).toBe(true);
    expect(u.snapshot()).toMatchObject({ name: 'Lan B', email: 'b@example.com', detailsVersion: 2, version: 2, tokenVersion: 1 });
  });

  it('happy: a role change revokes tokens', () => {
    const u = base();
    expect(u.update({ role: 'ADMIN' })).toBe(true);
    expect(u.snapshot()).toMatchObject({ role: 'ADMIN', detailsVersion: 2, version: 2, tokenVersion: 2 });
  });

  it('edge: same values → false, nothing bumped', () => {
    const u = base();
    expect(u.update({ name: 'Lan', email: 'lan@example.com', role: 'USER' })).toBe(false);
    expect(u.snapshot()).toMatchObject({ detailsVersion: 1, version: 1, tokenVersion: 1 });
  });

  it('negative: every mutation but delete on a DELETED user → USER_DELETED', () => {
    expect(codeOf(() => deleted().enable())).toBe('USER_DELETED');
    expect(codeOf(() => deleted().disable())).toBe('USER_DELETED');
    expect(codeOf(() => deleted().resetPassword('h'))).toBe('USER_DELETED');
    expect(codeOf(() => deleted().update({ name: 'X' }))).toBe('USER_DELETED');
    expect(codeOf(() => deleted().update({}))).toBe('USER_DELETED');
  });

  it('validation: validateProfile trims, keeps absent fields absent', () => {
    expect(validateProfile({ name: '  Ann ', email: ' a@b.co ' })).toEqual({ name: 'Ann', email: 'a@b.co' });
    expect(validateProfile({ role: 'ADMIN' })).toEqual({ role: 'ADMIN' });
  });

  it('validation: no field → atLeastOneField; bad name and email → fields', () => {
    const fields = (input: Parameters<typeof validateProfile>[0]) => {
      try {
        validateProfile(input);
      } catch (e) {
        return (e as DomainError).fields;
      }
      throw new Error('expected VALIDATION_FAILED');
    };
    expect(fields({})).toEqual([{ field: 'body', rule: 'atLeastOneField', params: {} }]);
    expect(fields({ name: '  ', email: 'nope' })).toEqual([
      { field: 'name', rule: 'minLength', params: { min: 1 } },
      { field: 'email', rule: 'email', params: {} },
    ]);
    expect(fields({ name: 'x'.repeat(101), email: `${'a'.repeat(250)}@b.co` })).toEqual([
      { field: 'name', rule: 'maxLength', params: { max: 100 } },
      { field: 'email', rule: 'maxLength', params: { max: 254 } },
    ]);
  });
});
