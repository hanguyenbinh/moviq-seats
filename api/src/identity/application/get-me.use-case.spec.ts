import { FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeUsers } from '../../../test/support/fakes/identity';
import { DomainError } from '../../shared/domain/domain-error';
import { User } from '../domain/user';
import { GetMeUseCase } from './get-me.use-case';

/** GET /me (contracts/api.md §Auth and me). */
describe('GetMeUseCase', () => {
  it('happy: account fields plus mustChangePassword', async () => {
    const users = new FakeUsers();
    users.put(
      User.restore({
        ...User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'h', preferredLocale: 'en' }).snapshot(),
        mustChangePassword: true,
      }),
    );
    expect(await new GetMeUseCase(new FakeUnitOfWork(), users).execute('u1')).toEqual({
      id: 'u1',
      name: 'Lan',
      email: 'lan@example.com',
      role: 'USER',
      preferredLocale: 'en',
      mustChangePassword: true,
    });
  });

  it('negative: an unknown id (row gone after the guard) → UNAUTHENTICATED', async () => {
    await expect(new GetMeUseCase(new FakeUnitOfWork(), new FakeUsers()).execute('u9')).rejects.toEqual(
      new DomainError('UNAUTHENTICATED'),
    );
  });
});
