import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { DisableUserUseCase } from './disable-user.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: POST /admin/users/:id/disable (R§10, R§13). */
describe('DisableUserUseCase', () => {
  let w: AdminWorld;
  let useCase: DisableUserUseCase;
  const run = (id: string) => w.uow.write((tx) => useCase.execute(tx, { id, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new DisableUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache);
    w.user('u1', { version: 3 });
  });

  it('happy: DISABLED, tokens revoked, UserUpdated, USER_DISABLE audit, auth cache raised', async () => {
    expect(await run('u1')).toEqual({ id: 'u1', status: 'DISABLED', changed: true });
    expect(w.users.get('u1')).toMatchObject({ status: 'DISABLED', tokenVersion: 2, version: 4 });
    expect(w.outbox.messages).toEqual([
      { type: 'UserUpdated', aggregateType: 'user', aggregateId: 'u1', data: {}, aggregateVersion: 4, correlationId: 'req-1' },
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({ action: 'USER_DISABLE', targetType: 'user', targetId: 'u1', before: { status: 'ACTIVE' }, after: { status: 'DISABLED' } }),
    ]);
    expect(w.authCache.calls).toEqual([{ userId: 'u1', version: 4 }]);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
  });

  it('happy: disabling an admin locks every ADMIN row in the one batch (R§4)', async () => {
    w.user('a2', { role: 'ADMIN' });
    w.user('a3', { role: 'ADMIN', status: 'DISABLED' });
    await run('a2');
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'a2', 'a3'], mode: 'update' }]);
    expect(w.users.get('a2').status).toBe('DISABLED');
  });

  it('edge: already DISABLED → no change, no audit row, no outbox event', async () => {
    w.user('u1', { status: 'DISABLED' });
    expect(await run('u1')).toEqual({ id: 'u1', status: 'DISABLED', changed: false });
    expect(w.users.saves).toBe(0);
    expect([w.auditRepo.rows, w.outbox.messages, w.authCache.calls]).toEqual([[], [], []]);
  });

  it('negative: DELETED → USER_DELETED; unknown → NOT_FOUND before any lock', async () => {
    w.user('d1', { status: 'DELETED' });
    expect(await codeOf(run('d1'))).toBe('USER_DELETED');
    w.uow.lockedUsers = [];
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    expect(w.uow.lockedUsers).toEqual([]);
  });

  it('negative: disabling yourself → SELF_ACTION, also when you are the only admin (before LAST_ADMIN)', async () => {
    expect(await codeOf(run('a1'))).toBe('SELF_ACTION');
    expect(w.users.get('a1').status).toBe('ACTIVE');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: a revoked actor → UNAUTHENTICATED', async () => {
    w.user('a1', { role: 'ADMIN', status: 'DISABLED' });
    expect(await codeOf(run('u1'))).toBe('UNAUTHENTICATED');
    expect(w.users.get('u1').status).toBe('ACTIVE');
  });
});
