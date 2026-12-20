import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { ResetPasswordUseCase } from './reset-password.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: POST /admin/users/:id/reset-password (R§10, R§13). */
describe('ResetPasswordUseCase', () => {
  let w: AdminWorld;
  let useCase: ResetPasswordUseCase;
  const run = async (id: string, password = 'temp-pass-2') => {
    const passwordHash = await useCase.prepare(password);
    return w.uow.write((tx) => useCase.execute(tx, { id, passwordHash, actor: w.actor, requestId: 'req-1' }));
  };

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new ResetPasswordUseCase(w.uow, w.users, w.hasher, w.outbox, w.audit, w.authCache);
    w.user('u1', { version: 2 });
  });

  it('happy: new hash, must_change_password, tokens revoked, UserUpdated, audit without any password', async () => {
    expect(await run('u1')).toEqual({ id: 'u1' });
    expect(w.users.get('u1')).toMatchObject({ passwordHash: 'hashed:temp-pass-2', mustChangePassword: true, tokenVersion: 2, version: 3, detailsVersion: 1 });
    expect(w.outbox.types()).toEqual(['UserUpdated']);
    expect(w.auditRepo.rows).toEqual([expect.objectContaining({ action: 'USER_RESET_PASSWORD', targetId: 'u1', before: null, after: null })]);
    expect(JSON.stringify(w.auditRepo.rows)).not.toContain('temp-pass-2');
    expect(w.authCache.calls).toEqual([{ userId: 'u1', version: 3 }]);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
  });

  it('negative: resetting your own password → SELF_ACTION', async () => {
    expect(await codeOf(run('a1'))).toBe('SELF_ACTION');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: DELETED → USER_DELETED; unknown → NOT_FOUND; revoked actor → UNAUTHENTICATED', async () => {
    w.user('d1', { status: 'DELETED' });
    expect(await codeOf(run('d1'))).toBe('USER_DELETED');
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    w.user('a1', { role: 'ADMIN', tokenVersion: 4 });
    expect(await codeOf(run('u1'))).toBe('UNAUTHENTICATED');
  });

  it('validation: prepare needs 8–72 bytes, reported on temporaryPassword', async () => {
    const short = await useCase.prepare('short').catch((e: DomainError) => e);
    expect((short as DomainError).fields).toEqual([{ field: 'temporaryPassword', rule: 'minLength', params: { min: 8 } }]);
    const long = await useCase.prepare('x'.repeat(73)).catch((e: DomainError) => e);
    expect((long as DomainError).fields).toEqual([{ field: 'temporaryPassword', rule: 'passwordBytes', params: { max: 72 } }]);
  });
});
