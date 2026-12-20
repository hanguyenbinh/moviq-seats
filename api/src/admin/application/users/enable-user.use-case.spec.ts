import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { EnableUserUseCase } from './enable-user.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: POST /admin/users/:id/enable. */
describe('EnableUserUseCase', () => {
  let w: AdminWorld;
  let useCase: EnableUserUseCase;
  const run = (id: string) => w.uow.write((tx) => useCase.execute(tx, { id, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new EnableUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache);
    w.user('u1', { status: 'DISABLED', tokenVersion: 2, version: 5 });
  });

  it('happy: ACTIVE, UserUpdated, USER_ENABLE audit, auth cache raised; only actor and target locked', async () => {
    expect(await run('u1')).toEqual({ id: 'u1', status: 'ACTIVE', changed: true });
    expect(w.users.get('u1')).toMatchObject({ status: 'ACTIVE', version: 6 });
    expect(w.outbox.types()).toEqual(['UserUpdated']);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({ action: 'USER_ENABLE', targetId: 'u1', before: { status: 'DISABLED' }, after: { status: 'ACTIVE' } }),
    ]);
    expect(w.authCache.calls).toEqual([{ userId: 'u1', version: 6 }]);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
  });

  it('edge: already ACTIVE → no change, no audit row', async () => {
    w.user('u1');
    expect(await run('u1')).toEqual({ id: 'u1', status: 'ACTIVE', changed: false });
    expect([w.auditRepo.rows, w.outbox.messages]).toEqual([[], []]);
    expect(w.users.saves).toBe(0);
  });

  it('negative: DELETED → USER_DELETED; unknown → NOT_FOUND; revoked actor → UNAUTHENTICATED', async () => {
    w.user('d1', { status: 'DELETED' });
    expect(await codeOf(run('d1'))).toBe('USER_DELETED');
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    w.user('a1', { role: 'ADMIN', tokenVersion: 5 });
    expect(await codeOf(run('u1'))).toBe('UNAUTHENTICATED');
  });
});
