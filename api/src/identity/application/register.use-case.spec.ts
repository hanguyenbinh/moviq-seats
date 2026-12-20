import { FakeHasher, FakeIds, FakeTokens, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeUsers } from '../../../test/support/fakes/identity';
import { DomainError } from '../../shared/domain/domain-error';
import { User } from '../domain/user';
import { RegisterUseCase } from './register.use-case';

const error = async (p: Promise<unknown>): Promise<DomainError> => {
  try {
    await p;
  } catch (e) {
    return e as DomainError;
  }
  throw new Error('expected a DomainError');
};

/** T043: register (FR-001, R§10, R§12). */
describe('RegisterUseCase', () => {
  let users: FakeUsers;
  let tokens: FakeTokens;
  let uow: FakeUnitOfWork;
  let useCase: RegisterUseCase;

  beforeEach(() => {
    users = new FakeUsers();
    tokens = new FakeTokens();
    uow = new FakeUnitOfWork();
    useCase = new RegisterUseCase(uow, users, new FakeHasher(), tokens, new FakeIds());
  });

  it('happy: stores a hashed ACTIVE USER and returns {token, user}; preferredLocale null without locale', async () => {
    const res = await useCase.execute({ name: ' Lan ', email: 'Lan@Example.com', password: 'password1' });
    const row = users.get(res.user.id);
    expect(row).toMatchObject({ name: 'Lan', email: 'Lan@Example.com', passwordHash: 'hashed:password1', status: 'ACTIVE', role: 'USER' });
    expect(res.user).toEqual({ id: row.id, name: 'Lan', email: 'Lan@Example.com', role: 'USER', preferredLocale: null });
    expect(tokens.issued).toEqual([{ sub: row.id, role: 'USER', tv: 1 }]);
    expect(res.token).toBe(`token:${row.id}:1`);
    expect(uow.commits).toBe(1);
  });

  it('edge: locale given → preferredLocale stored', async () => {
    const res = await useCase.execute({ name: 'Lan', email: 'lan@example.com', password: 'password1', locale: 'vi' });
    expect(res.user.preferredLocale).toBe('vi');
    expect(users.get(res.user.id).preferredLocale).toBe('vi');
  });

  it('negative: an email already registered in another case → EMAIL_TAKEN, no token', async () => {
    users.put(User.create({ id: 'u0', name: 'Old', email: 'lan@example.com', passwordHash: 'h', preferredLocale: null }));
    const e = await error(useCase.execute({ name: 'Lan', email: 'LAN@example.com', password: 'password1' }));
    expect(e.code).toBe('EMAIL_TAKEN');
    expect(users.rows.size).toBe(1);
    expect(tokens.issued).toHaveLength(0);
  });

  it('validation: bad fields → VALIDATION_FAILED with every field; nothing stored', async () => {
    const e = await error(useCase.execute({ name: '', email: 'nope', password: '1234567' }));
    expect(e.code).toBe('VALIDATION_FAILED');
    expect(e.fields?.map((f) => f.field)).toEqual(['name', 'email', 'password']);
    expect(users.rows.size).toBe(0);
  });
});
