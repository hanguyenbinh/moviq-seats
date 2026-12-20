import { FakeUnitOfWork } from '../../../test/support/fakes';
import { DomainError } from '../domain/domain-error';
import { LockedUser } from './unit-of-work';
import { assertActor, lockWithActor } from './actor-check';

const user = (o: Partial<LockedUser> = {}): LockedUser => ({ id: 'u1', role: 'USER', status: 'ACTIVE', tokenVersion: 3, ...o });
const unauth = new DomainError('UNAUTHENTICATED');

/** T124: the one actor re-check of R§4. */
describe('actor re-check', () => {
  it('happy: ACTIVE with the same token_version passes (role not asked)', () => {
    expect(() => assertActor(user(), { id: 'u1', tokenVersion: 3 })).not.toThrow();
  });

  it('happy: an admin write needs role ADMIN and passes for one', () => {
    expect(() => assertActor(user({ role: 'ADMIN' }), { id: 'u1', tokenVersion: 3, role: 'ADMIN' })).not.toThrow();
  });

  it('negative: missing row, DISABLED, DELETED, another token_version, or not ADMIN for an admin write → UNAUTHENTICATED', () => {
    const claim = { id: 'u1', tokenVersion: 3 };
    expect(() => assertActor(undefined, claim)).toThrow(unauth);
    expect(() => assertActor(user({ status: 'DISABLED' }), claim)).toThrow(unauth);
    expect(() => assertActor(user({ status: 'DELETED' }), claim)).toThrow(unauth);
    expect(() => assertActor(user({ tokenVersion: 4 }), claim)).toThrow(unauth);
    expect(() => assertActor(user(), { ...claim, role: 'ADMIN' })).toThrow(unauth);
  });

  it('happy: lockWithActor takes one batch of the caller and the others in id order, each once', async () => {
    const uow = new FakeUnitOfWork();
    for (const id of ['u1', 'u2', 'u3']) uow.users.set(id, user({ id }));
    const locked = await uow.write((tx) => lockWithActor(tx, { id: 'u2', tokenVersion: 3 }, ['u3', 'u1', 'u2'], 'share'));
    expect(uow.lockedUsers).toEqual([{ ids: ['u1', 'u2', 'u3'], mode: 'share' }]);
    expect([...locked.keys()].sort()).toEqual(['u1', 'u2', 'u3']);
  });

  it('negative: lockWithActor refuses a caller disabled under the lock; nothing else is read', async () => {
    const uow = new FakeUnitOfWork();
    uow.users.set('u1', user({ status: 'DISABLED' }));
    await expect(uow.write((tx) => lockWithActor(tx, { id: 'u1', tokenVersion: 3 }, [], 'update'))).rejects.toThrow(unauth);
    expect(uow.rollbacks).toBe(1);
  });
});
