import { JwtService } from '@nestjs/jwt';
import { FakeCache, FakeUnitOfWork } from '../../../test/support/fakes';
import { DomainError } from '../../shared/domain/domain-error';
import { JwtAuthenticator } from './jwt-authenticator';

const SECRET = 's'.repeat(32);
const sign = (payload: object, secret = SECRET) => new JwtService({ secret }).sign(payload, { algorithm: 'HS256' });
const ID = '0190a6f0-0000-7000-8000-000000000001';

/** Coverage review 2026-12-19: Bearer parsing and claim checks before any user read (R§10, R§3 step 3). */
describe('JwtAuthenticator (no DB needed)', () => {
  const auth = () => new JwtAuthenticator(SECRET, new FakeCache(), new FakeUnitOfWork());
  const refused = (headers: Record<string, string | string[] | undefined>) =>
    expect(auth().authenticate(headers)).rejects.toEqual(new DomainError('UNAUTHENTICATED'));

  it('happy: no Authorization header → anonymous (null)', async () => {
    expect(await auth().authenticate({})).toBeNull();
  });

  it.each([['Basic abc'], ['Bearer'], ['Bearer a b'], [['Bearer x', 'Bearer y']]])('negative: header %p → UNAUTHENTICATED', async (h) => {
    await refused({ authorization: h });
  });

  it('negative: a token signed with another secret, or not a JWT → UNAUTHENTICATED', async () => {
    await refused({ authorization: `Bearer ${sign({ sub: ID, tv: 1 }, 'x'.repeat(32))}` });
    await refused({ authorization: 'Bearer not.a.jwt' });
  });

  it.each([
    ['sub not a uuid', { sub: 'u1', tv: 1 }],
    ['sub missing', { tv: 1 }],
    ['tv a string', { sub: ID, tv: '1' }],
    ['tv missing', { sub: ID }],
  ])('validation: claims with %s → UNAUTHENTICATED', async (_name, payload) => {
    await refused({ authorization: `Bearer ${sign(payload)}` });
  });
});
