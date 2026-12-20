import { FakeOutbox, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeAuthCache, FakeUsers } from '../../../test/support/fakes/identity';
import { User } from '../domain/user';
import { LogoutAllUseCase } from './logout-all.use-case';

/** T043: log out everywhere (R§10). */
describe('LogoutAllUseCase', () => {
  it('happy: token_version + 1, UserUpdated in the tx, auth cache raised after commit', async () => {
    const users = new FakeUsers();
    const outbox = new FakeOutbox();
    const authCache = new FakeAuthCache();
    const uow = new FakeUnitOfWork();
    users.put(User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'h', preferredLocale: null }));
    await new LogoutAllUseCase(uow, users, outbox, authCache).execute({ userId: 'u1', requestId: 'req-9' });
    expect(users.get('u1')).toMatchObject({ tokenVersion: 2, version: 2, detailsVersion: 1 });
    expect(uow.lockedUsers).toEqual([{ ids: ['u1'], mode: 'update' }]);
    expect(outbox.messages).toEqual([
      { type: 'UserUpdated', aggregateType: 'user', aggregateId: 'u1', data: {}, aggregateVersion: 2, correlationId: 'req-9' },
    ]);
    expect(authCache.calls).toEqual([{ userId: 'u1', version: 2 }]);
  });

  it('negative: a failing tx → no auth-cache write (after commit only)', async () => {
    const users = new FakeUsers();
    const authCache = new FakeAuthCache();
    users.put(User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'h', preferredLocale: null }));
    const outbox = new FakeOutbox();
    jest.spyOn(outbox, 'append').mockRejectedValue(new Error('db down'));
    await expect(
      new LogoutAllUseCase(new FakeUnitOfWork(), users, outbox, authCache).execute({ userId: 'u1', requestId: 'r' }),
    ).rejects.toThrow('db down');
    expect(authCache.calls).toHaveLength(0);
  });

  it('negative (coverage review): an unknown user → UNAUTHENTICATED, nothing written', async () => {
    const outbox = new FakeOutbox();
    await expect(
      new LogoutAllUseCase(new FakeUnitOfWork(), new FakeUsers(), outbox, new FakeAuthCache()).execute({ userId: 'nobody', requestId: 'r' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(outbox.messages).toEqual([]);
  });
});
