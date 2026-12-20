import { FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeUsers } from '../../../test/support/fakes/identity';
import { User } from '../domain/user';
import { UpdatePreferencesUseCase } from './update-preferences.use-case';

/** T043: preferences (R§15). */
describe('UpdatePreferencesUseCase', () => {
  it('happy: preferredLocale saved; details_version and token_version unchanged; returns the new version', async () => {
    const users = new FakeUsers();
    const uow = new FakeUnitOfWork();
    users.put(User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'h', preferredLocale: null }));
    const res = await new UpdatePreferencesUseCase(uow, users).execute({ userId: 'u1', preferredLocale: 'vi' });
    expect(res).toEqual({ preferredLocale: 'vi', version: 2 });
    expect(users.get('u1')).toMatchObject({ preferredLocale: 'vi', detailsVersion: 1, tokenVersion: 1, version: 2 });
    expect(uow.lockedUsers).toEqual([{ ids: ['u1'], mode: 'update' }]);
  });

  it('negative (coverage review): an unknown user → UNAUTHENTICATED', async () => {
    await expect(
      new UpdatePreferencesUseCase(new FakeUnitOfWork(), new FakeUsers()).execute({ userId: 'nobody', preferredLocale: 'en' }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});
