import { AdminWorld } from '../../../../test/support/fakes/admin';
import { BulkUsersUseCase } from './bulk-users.use-case';
import { DeleteUserUseCase } from './delete-user.use-case';
import { DisableUserUseCase } from './disable-user.use-case';
import { EnableUserUseCase } from './enable-user.use-case';

/** T088/T097: each bulk item answers what its single route answers (R§5). */
describe('BulkUsersUseCase', () => {
  let w: AdminWorld;
  let bulk: BulkUsersUseCase;
  const item = (action: 'disable' | 'enable' | 'delete', id: string) =>
    w.uow.write((tx) => bulk.item(action, { actor: w.actor, requestId: 'req-1' })(id, tx));

  beforeEach(() => {
    w = new AdminWorld();
    bulk = new BulkUsersUseCase(
      new DisableUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache),
      new EnableUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache),
      new DeleteUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache, w.ids, w.clock),
    );
    w.user('u1');
  });

  it('happy: disable and delete change the user and write one audit row each; enable of an ACTIVE user is ok and silent', async () => {
    expect(await item('disable', 'u1')).toEqual({ status: 200, stored: { id: 'u1' } });
    expect(await item('enable', 'u1')).toEqual({ status: 200, stored: { id: 'u1' } });
    expect(await item('enable', 'u1')).toEqual({ status: 200, stored: { id: 'u1' } });
    expect(await item('delete', 'u1')).toEqual({ status: 202, stored: { id: 'u1' } });
    expect(w.auditRepo.actions()).toEqual(['USER_DISABLE', 'USER_ENABLE', 'USER_DELETE']);
  });

  it('edge: a no-op item (disable of a DISABLED user, delete of a DELETED one) is ok with no audit row', async () => {
    w.user('d1', { status: 'DISABLED' });
    w.user('x1', { status: 'DELETED' });
    expect((await item('disable', 'd1')).status).toBe(200);
    expect((await item('delete', 'x1')).status).toBe(202);
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: the item throws the single route\'s domain error (USER_DELETED, SELF_ACTION, NOT_FOUND)', async () => {
    w.user('x1', { status: 'DELETED' });
    await expect(item('disable', 'x1')).rejects.toMatchObject({ code: 'USER_DELETED' });
    await expect(item('enable', 'x1')).rejects.toMatchObject({ code: 'USER_DELETED' });
    await expect(item('delete', 'a1')).rejects.toMatchObject({ code: 'SELF_ACTION' });
    await expect(item('disable', 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
