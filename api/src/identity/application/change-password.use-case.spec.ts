import { FakeHasher, FakeOutbox, FakeTokens, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeAuthCache, FakeLoginThrottle, FakeUsers } from '../../../test/support/fakes/identity';
import { DomainError } from '../../shared/domain/domain-error';
import { User } from '../domain/user';
import { ChangePasswordUseCase } from './change-password.use-case';

const error = async (p: Promise<unknown>): Promise<DomainError> => {
  try {
    await p;
  } catch (e) {
    return e as DomainError;
  }
  throw new Error('expected a DomainError');
};

/** T043: change password (R§10). */
describe('ChangePasswordUseCase', () => {
  let users: FakeUsers;
  let tokens: FakeTokens;
  let throttle: FakeLoginThrottle;
  let outbox: FakeOutbox;
  let authCache: FakeAuthCache;
  let uow: FakeUnitOfWork;
  let useCase: ChangePasswordUseCase;

  beforeEach(() => {
    users = new FakeUsers();
    tokens = new FakeTokens();
    throttle = new FakeLoginThrottle();
    outbox = new FakeOutbox();
    authCache = new FakeAuthCache();
    uow = new FakeUnitOfWork();
    useCase = new ChangePasswordUseCase(uow, users, new FakeHasher(), tokens, throttle, outbox, authCache);
    users.put(
      User.restore({
        ...User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'hashed:old-password', preferredLocale: null }).snapshot(),
        mustChangePassword: true,
      }),
    );
  });

  const run = (currentPassword: string, newPassword = 'new-password') =>
    useCase.execute({ userId: 'u1', currentPassword, newPassword, requestId: 'req-1' });

  it('happy: new hash, token_version + 1, must_change_password cleared, new token, UserUpdated, auth cache after commit', async () => {
    const res = await run('old-password');
    expect(res).toEqual({ token: 'token:u1:2' });
    expect(users.get('u1')).toMatchObject({ passwordHash: 'hashed:new-password', tokenVersion: 2, mustChangePassword: false, version: 2 });
    expect(uow.lockedUsers).toEqual([{ ids: ['u1'], mode: 'update' }]);
    expect(outbox.messages).toEqual([
      { type: 'UserUpdated', aggregateType: 'user', aggregateId: 'u1', data: {}, aggregateVersion: 2, correlationId: 'req-1' },
    ]);
    expect(authCache.calls).toEqual([{ userId: 'u1', version: 2 }]);
  });

  it('negative: wrong current password → INVALID_CURRENT_PASSWORD, one pwfail counted, nothing changed', async () => {
    expect((await error(run('nope-nope'))).code).toBe('INVALID_CURRENT_PASSWORD');
    expect(throttle.counts.get('pw:u1')).toBe(1);
    expect(users.get('u1')).toMatchObject({ tokenVersion: 1, mustChangePassword: true });
    expect(outbox.messages).toHaveLength(0);
    expect(authCache.calls).toHaveLength(0);
  });

  it('edge: pwfail 5 → TOO_MANY_ATTEMPTS with retryAfter, even with the right current password', async () => {
    throttle.set('pw:u1', 5);
    const e = await error(run('old-password'));
    expect(e.code).toBe('TOO_MANY_ATTEMPTS');
    expect(e.params).toEqual({ retryAfter: 900 });
    expect(users.get('u1').tokenVersion).toBe(1);
  });

  it('edge: the 5th wrong attempt still answers INVALID_CURRENT_PASSWORD; the 6th is TOO_MANY_ATTEMPTS', async () => {
    for (let i = 0; i < 5; i++) expect((await error(run('nope-nope'))).code).toBe('INVALID_CURRENT_PASSWORD');
    expect((await error(run('old-password'))).code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('validation: new password 7 bytes → VALIDATION_FAILED on newPassword; nothing counted or changed', async () => {
    const e = await error(run('old-password', '1234567'));
    expect(e.code).toBe('VALIDATION_FAILED');
    expect(e.fields).toEqual([{ field: 'newPassword', rule: 'minLength', params: { min: 8 } }]);
    expect(throttle.counts.size).toBe(0);
    expect(users.get('u1').tokenVersion).toBe(1);
  });

  it('negative (coverage review): an unknown user → UNAUTHENTICATED, no failure counted', async () => {
    const e = await error(useCase.execute({ userId: 'nobody', currentPassword: 'old-password', newPassword: 'new-password', requestId: 'r' }));
    expect(e.code).toBe('UNAUTHENTICATED');
    expect(outbox.messages).toEqual([]);
  });

  it('edge (coverage review): the user is gone when the row lock is taken → UNAUTHENTICATED, nothing written', async () => {
    const real = users.findById.bind(users);
    let n = 0;
    jest.spyOn(users, 'findById').mockImplementation(async (scope, id) => (++n === 1 ? real(scope, id) : null));
    expect((await error(run('old-password'))).code).toBe('UNAUTHENTICATED');
    expect(outbox.messages).toEqual([]);
    expect(authCache.calls).toEqual([]);
  });

  it('edge (coverage review): another password change won between the check and the lock → INVALID_CURRENT_PASSWORD', async () => {
    const hasher = new FakeHasher();
    jest.spyOn(hasher, 'hash').mockImplementation(async (plain) => {
      // The other change commits while this request hashes outside the tx.
      const u = users.get('u1')!;
      users.put(User.restore({ ...u, passwordHash: 'hashed:someone-else' }));
      return `hashed:${plain}`;
    });
    const racing = new ChangePasswordUseCase(uow, users, hasher, tokens, throttle, outbox, authCache);
    const e = await error(racing.execute({ userId: 'u1', currentPassword: 'old-password', newPassword: 'new-password', requestId: 'r' }));
    expect(e.code).toBe('INVALID_CURRENT_PASSWORD');
    expect(users.get('u1')?.passwordHash).toBe('hashed:someone-else');
    expect(outbox.messages).toEqual([]);
  });
});

/** Review B4: the attempt is reserved before the bcrypt verify, so a parallel burst cannot pass the lock (R§10). */
describe('ChangePasswordUseCase lockout under a parallel burst', () => {
  const setup = () => {
    const users = new FakeUsers();
    const throttle = new FakeLoginThrottle();
    const hasher = new FakeHasher();
    const verify = jest.spyOn(hasher, 'verify');
    users.put(
      User.restore({
        ...User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'hashed:old-password', preferredLocale: null }).snapshot(),
      }),
    );
    const useCase = new ChangePasswordUseCase(new FakeUnitOfWork(), users, hasher, new FakeTokens(), throttle, new FakeOutbox(), new FakeAuthCache());
    const run = (currentPassword: string) => useCase.execute({ userId: 'u1', currentPassword, newPassword: 'new-password', requestId: 'r' });
    return { users, throttle, verify, run };
  };

  it('negative: 6 concurrent wrong attempts → at most 5 reach the hasher, the rest are TOO_MANY_ATTEMPTS', async () => {
    const { verify, run } = setup();
    const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => run('nope-nope')));
    const codes = outcomes.map((o) => (o.status === 'rejected' ? (o.reason as DomainError).code : 'OK'));
    expect(verify.mock.calls.length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 'INVALID_CURRENT_PASSWORD')).toHaveLength(5);
    expect(codes.filter((c) => c === 'TOO_MANY_ATTEMPTS')).toHaveLength(1);
  });

  it('happy: a correct password after 4 failures succeeds and does not count as a failure', async () => {
    const { throttle, run } = setup();
    for (let i = 0; i < 4; i++) await run('nope-nope').catch(() => undefined);
    await expect(run('old-password')).resolves.toEqual({ token: 'token:u1:2' });
    expect(throttle.counts.get('pw:u1')).toBe(4);
  });
});
