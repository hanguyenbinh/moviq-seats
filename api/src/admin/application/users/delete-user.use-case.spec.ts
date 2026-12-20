import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { DeleteUserUseCase } from './delete-user.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: DELETE /admin/users/:id (FR-017, R§7, R§10, R§13). */
describe('DeleteUserUseCase', () => {
  let w: AdminWorld;
  let useCase: DeleteUserUseCase;
  const run = (id: string) => w.uow.write((tx) => useCase.execute(tx, { id, actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new DeleteUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache, w.ids, w.clock);
    w.user('u1', { version: 3 });
  });

  it('happy: soft-deleted and anonymised, tokens revoked, UserDeleted, USER_DELETE audit, auth cache raised', async () => {
    expect(await run('u1')).toEqual({ id: 'u1', changed: true });
    const row = w.users.get('u1');
    expect(row).toMatchObject({
      status: 'DELETED',
      name: 'Deleted user',
      email: 'deleted+u1@invalid',
      tokenVersion: 2,
      version: 4,
      deletedAt: w.clock.now(),
    });
    expect(row.passwordHash).not.toBe('h');
    expect(w.outbox.messages).toEqual([
      { type: 'UserDeleted', aggregateType: 'user', aggregateId: 'u1', data: {}, aggregateVersion: 4, correlationId: 'req-1' },
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'USER_DELETE',
        targetId: 'u1',
        before: { role: 'USER', status: 'ACTIVE' },
        after: { status: 'DELETED' },
      }),
    ]);
    expect(w.authCache.calls).toEqual([{ userId: 'u1', version: 4 }]);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
  });

  it('happy: deleting an admin locks every ADMIN row with the actor and the target', async () => {
    w.user('a2', { role: 'ADMIN' });
    await run('a2');
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'a2'], mode: 'update' }]);
  });

  it('edge: already DELETED → success, no change, no audit row, no outbox event', async () => {
    w.user('d1', { status: 'DELETED', deletedAt: new Date('2026-12-01T00:00:00Z') });
    expect(await run('d1')).toEqual({ id: 'd1', changed: false });
    expect([w.auditRepo.rows, w.outbox.messages, w.authCache.calls]).toEqual([[], [], []]);
    expect(w.users.saves).toBe(0);
  });

  it('negative: deleting yourself → SELF_ACTION; unknown → NOT_FOUND; revoked actor → UNAUTHENTICATED', async () => {
    expect(await codeOf(run('a1'))).toBe('SELF_ACTION');
    expect(await codeOf(run('nope'))).toBe('NOT_FOUND');
    w.user('a1', { role: 'ADMIN', tokenVersion: 2 });
    expect(await codeOf(run('u1'))).toBe('UNAUTHENTICATED');
    expect(w.users.get('u1').status).toBe('ACTIVE');
  });
});
