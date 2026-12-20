import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { CreateUserUseCase } from './create-user.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: POST /admin/users (R§10, R§13). */
describe('CreateUserUseCase', () => {
  let w: AdminWorld;
  let useCase: CreateUserUseCase;
  const input = { name: ' Ann ', email: ' Ann@Example.com ', role: 'ADMIN' as const, temporaryPassword: 'temp-pass-1' };
  const run = async (i = input) => {
    const draft = await useCase.prepare(i);
    return w.uow.write((tx) => useCase.execute(tx, { draft, actor: w.actor, requestId: 'req-1' }));
  };

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new CreateUserUseCase(w.users, w.hasher, w.audit, w.ids);
  });

  it('happy: inserts the user with the chosen role and must_change_password; answers {id}; one audit row, redacted', async () => {
    const { id } = await run();
    expect(w.users.get(id)).toMatchObject({
      name: 'Ann',
      email: 'Ann@Example.com',
      role: 'ADMIN',
      status: 'ACTIVE',
      mustChangePassword: true,
      passwordHash: 'hashed:temp-pass-1',
      tokenVersion: 1,
    });
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        actorId: 'a1',
        action: 'USER_CREATE',
        targetType: 'user',
        targetId: id,
        before: null,
        after: { name: '<redacted>', email: '<redacted>', role: 'ADMIN', status: 'ACTIVE' },
        requestId: 'req-1',
      }),
    ]);
    expect(JSON.stringify(w.auditRepo.rows)).not.toContain('temp-pass-1');
  });

  it('happy: only the actor is locked, FOR SHARE (no existing row is written, R§4)', async () => {
    await run();
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1'], mode: 'share' }]);
  });

  it('negative: an email already in use (any case) → EMAIL_TAKEN, no audit row', async () => {
    w.user('u1', { email: 'ann@example.com' });
    expect(await codeOf(run())).toBe('EMAIL_TAKEN');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: a revoked or non-admin actor → UNAUTHENTICATED, nothing inserted', async () => {
    w.user('a1', { role: 'ADMIN', tokenVersion: 3 });
    expect(await codeOf(run())).toBe('UNAUTHENTICATED');
    expect(w.users.rows.size).toBe(1);
  });

  it('validation: prepare reports every bad field, the password as temporaryPassword', async () => {
    const err = await useCase.prepare({ name: ' ', email: 'x', role: 'USER', temporaryPassword: 'short' }).catch((e: DomainError) => e);
    expect((err as DomainError).code).toBe('VALIDATION_FAILED');
    expect((err as DomainError).fields).toEqual([
      { field: 'name', rule: 'minLength', params: { min: 1 } },
      { field: 'email', rule: 'email', params: {} },
      { field: 'temporaryPassword', rule: 'minLength', params: { min: 8 } },
    ]);
  });
});
