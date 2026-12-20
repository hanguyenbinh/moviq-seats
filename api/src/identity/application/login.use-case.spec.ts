import { FakeHasher, FakeTokens, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeLoginThrottle, FakeUsers } from '../../../test/support/fakes/identity';
import { DomainError } from '../../shared/domain/domain-error';
import { User, UserState } from '../domain/user';
import { LoginUseCase } from './login.use-case';

const error = async (p: Promise<unknown>): Promise<DomainError> => {
  try {
    await p;
  } catch (e) {
    return e as DomainError;
  }
  throw new Error('expected a DomainError');
};

const DUMMY = 'hashed:dummy-for-unknown-emails';
const IP = '10.0.0.1';

/** T043: login (FR-002, R§10). */
describe('LoginUseCase', () => {
  let users: FakeUsers;
  let hasher: FakeHasher;
  let tokens: FakeTokens;
  let throttle: FakeLoginThrottle;
  let delays: number[];
  let useCase: LoginUseCase;

  const add = (over: Partial<UserState> = {}) =>
    users.put(
      User.restore({
        ...User.create({ id: 'u1', name: 'Lan', email: 'Lan@Example.com', passwordHash: 'hashed:password1', preferredLocale: null }).snapshot(),
        ...over,
      }),
    );

  beforeEach(() => {
    users = new FakeUsers();
    hasher = new FakeHasher();
    tokens = new FakeTokens();
    throttle = new FakeLoginThrottle();
    delays = [];
    useCase = new LoginUseCase(new FakeUnitOfWork(), users, hasher, tokens, throttle, {
      dummyHash: DUMMY,
      delay: async (ms) => {
        delays.push(ms);
      },
    });
  });

  it('happy: correct password (email in any case) → {token, user, mustChangePassword}', async () => {
    add({ mustChangePassword: true, tokenVersion: 3 });
    const res = await useCase.execute({ email: 'lan@EXAMPLE.com', password: 'password1', ip: IP });
    expect(res).toEqual({
      token: 'token:u1:3',
      user: { id: 'u1', name: 'Lan', email: 'Lan@Example.com', role: 'USER', preferredLocale: null },
      mustChangePassword: true,
    });
    expect(tokens.issued).toEqual([{ sub: 'u1', role: 'USER', tv: 3 }]);
  });

  it('negative: wrong password → INVALID_CREDENTIALS and one failure counted', async () => {
    add();
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'wrong-pass', ip: IP }))).code).toBe(
      'INVALID_CREDENTIALS',
    );
    expect(throttle.counts.get(`lan@example.com:${IP}`)).toBe(1);
  });

  it('negative: unknown email → the dummy hash is verified, INVALID_CREDENTIALS, failure counted', async () => {
    const verify = jest.spyOn(hasher, 'verify');
    const e = await error(useCase.execute({ email: 'who@example.com', password: 'password1', ip: IP }));
    expect(e.code).toBe('INVALID_CREDENTIALS');
    expect(e.params).toEqual({});
    expect(verify).toHaveBeenCalledWith('password1', DUMMY);
    expect(throttle.counts.get(`who@example.com:${IP}`)).toBe(1);
    expect(tokens.issued).toHaveLength(0);
  });

  it('negative: ACCOUNT_DISABLED only after a correct password; a wrong one stays INVALID_CREDENTIALS', async () => {
    add({ status: 'DISABLED' });
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'wrong-pass', ip: IP }))).code).toBe(
      'INVALID_CREDENTIALS',
    );
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP }))).code).toBe(
      'ACCOUNT_DISABLED',
    );
    expect(tokens.issued).toHaveLength(0);
  });

  it('negative: a DELETED user cannot log in, even with the right password', async () => {
    add({ status: 'DELETED' });
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP }))).code).toBe(
      'INVALID_CREDENTIALS',
    );
  });

  it('edge: locked (ip,email) → TOO_MANY_ATTEMPTS with retryAfter even with a correct password', async () => {
    add();
    throttle.set(`lan@example.com:${IP}`, 5);
    const verify = jest.spyOn(hasher, 'verify');
    const e = await error(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP }));
    expect(e.code).toBe('TOO_MANY_ATTEMPTS');
    expect(e.params).toEqual({ retryAfter: 900 });
    expect(verify).not.toHaveBeenCalled();
    expect(tokens.issued).toHaveLength(0);
  });

  it('edge: the 6th attempt after 5 failures is refused; another IP is still allowed', async () => {
    add();
    for (let i = 0; i < 5; i++) {
      expect((await error(useCase.execute({ email: 'lan@example.com', password: 'bad-pass', ip: IP }))).code).toBe(
        'INVALID_CREDENTIALS',
      );
    }
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP }))).code).toBe(
      'TOO_MANY_ATTEMPTS',
    );
    await expect(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: '10.0.0.2' })).resolves.toMatchObject({
      token: 'token:u1:1',
    });
  });

  it('happy: success resets the (ip,email) counter', async () => {
    add();
    throttle.set(`lan@example.com:${IP}`, 4);
    await useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP });
    expect(throttle.counts.get(`lan@example.com:${IP}`)).toBeUndefined();
  });

  it('edge: per-email total ≥ 50 → each attempt waits 1 s, but is never refused', async () => {
    add();
    throttle.set('lan@example.com', 50);
    await expect(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP })).resolves.toMatchObject({
      token: 'token:u1:1',
    });
    expect(delays).toEqual([1000]);
  });

  it('edge: under the per-email total → no delay', async () => {
    add();
    throttle.set('lan@example.com', 49);
    await useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP });
    expect(delays).toEqual([]);
  });
});

/** Review B4: the (ip, email) attempt is reserved before the bcrypt verify (R§10). */
describe('LoginUseCase lockout under a parallel burst', () => {
  const setup = () => {
    const users = new FakeUsers();
    const hasher = new FakeHasher();
    const verify = jest.spyOn(hasher, 'verify');
    const throttle = new FakeLoginThrottle();
    users.put(
      User.restore(User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'hashed:password1', preferredLocale: null }).snapshot()),
    );
    const useCase = new LoginUseCase(new FakeUnitOfWork(), users, hasher, new FakeTokens(), throttle, {
      dummyHash: DUMMY,
      delay: async () => undefined,
    });
    return { throttle, verify, useCase };
  };

  it('negative: 6 concurrent wrong attempts from one (ip, email) → at most 5 reach the hasher', async () => {
    const { verify, useCase } = setup();
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, () => useCase.execute({ email: 'lan@example.com', password: 'bad-pass', ip: IP })),
    );
    const codes = outcomes.map((o) => (o.status === 'rejected' ? (o.reason as DomainError).code : 'OK'));
    expect(verify.mock.calls.length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 'TOO_MANY_ATTEMPTS')).toHaveLength(1);
  });

  it('edge: ACCOUNT_DISABLED with the right password does not add to the failure count', async () => {
    const users = new FakeUsers();
    const throttle = new FakeLoginThrottle();
    users.put(
      User.restore({
        ...User.create({ id: 'u1', name: 'Lan', email: 'lan@example.com', passwordHash: 'hashed:password1', preferredLocale: null }).snapshot(),
        status: 'DISABLED',
      }),
    );
    const useCase = new LoginUseCase(new FakeUnitOfWork(), users, new FakeHasher(), new FakeTokens(), throttle, {
      dummyHash: DUMMY,
      delay: async () => undefined,
    });
    expect((await error(useCase.execute({ email: 'lan@example.com', password: 'password1', ip: IP }))).code).toBe('ACCOUNT_DISABLED');
    expect(throttle.counts.get(`lan@example.com:${IP}`) ?? 0).toBe(0);
  });
});
