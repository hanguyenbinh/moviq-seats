import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { LockedUser } from '../../../shared/application/unit-of-work';
import { assertNotLastAdmin, lockAdminBatch } from './user-batch';

const locked = (rows: Array<[string, 'USER' | 'ADMIN', 'ACTIVE' | 'DISABLED' | 'DELETED']>) =>
  new Map<string, LockedUser>(rows.map(([id, role, status]) => [id, { id, role, status, tokenVersion: 1 }]));

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T097: the one user lock batch of an admin write and its checks (R§4, R§13). */
describe('lockAdminBatch', () => {
  let w: AdminWorld;
  beforeEach(() => {
    w = new AdminWorld();
    w.user('u1');
  });
  const batch = (p: { targetId?: string; withAdmins: boolean; mode?: 'share' | 'update' }) =>
    w.uow.write((tx) => lockAdminBatch(tx, w.users, w.uow.read(), { actor: w.actor, mode: p.mode ?? 'update', ...p }));

  it('happy: actor and target in one batch, ids ascending, in the given mode', async () => {
    const m = await batch({ targetId: 'u1', withAdmins: false });
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
    expect([...m.keys()]).toEqual(['a1', 'u1']);
  });

  it('happy: withAdmins adds every ADMIN row, whatever its status, once', async () => {
    w.user('a2', { role: 'ADMIN', status: 'DISABLED' });
    w.user('a3', { role: 'ADMIN' });
    await batch({ targetId: 'a3', withAdmins: true });
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'a2', 'a3'], mode: 'update' }]);
  });

  it('edge: no target → the actor alone (share mode for a create)', async () => {
    await batch({ withAdmins: false, mode: 'share' });
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1'], mode: 'share' }]);
  });

  it('negative: the actor must be a locked ACTIVE ADMIN with the token version of the request, else UNAUTHENTICATED (R§4)', async () => {
    w.user('a1', { role: 'ADMIN', tokenVersion: 2 });
    expect(await codeOf(batch({ withAdmins: false }))).toBe('UNAUTHENTICATED');
    w.user('a1', { role: 'ADMIN', status: 'DISABLED' });
    expect(await codeOf(batch({ withAdmins: false }))).toBe('UNAUTHENTICATED');
    w.user('a1', { role: 'USER' });
    expect(await codeOf(batch({ withAdmins: false }))).toBe('UNAUTHENTICATED');
    w.uow.users.delete('a1');
    expect(await codeOf(batch({ withAdmins: false }))).toBe('UNAUTHENTICATED');
  });
});

describe('assertNotLastAdmin', () => {
  it('negative: the target is the only ACTIVE admin → LAST_ADMIN', () => {
    expect(() => assertNotLastAdmin(locked([['a1', 'ADMIN', 'ACTIVE'], ['a2', 'ADMIN', 'DISABLED'], ['u1', 'USER', 'ACTIVE']]), 'a1')).toThrow(
      expect.objectContaining({ code: 'LAST_ADMIN' }),
    );
  });

  it('happy: another ACTIVE admin remains (the target is excluded from the count)', () => {
    expect(() => assertNotLastAdmin(locked([['a1', 'ADMIN', 'ACTIVE'], ['a2', 'ADMIN', 'ACTIVE']]), 'a1')).not.toThrow();
  });

  it('edge: a target that is not an ACTIVE admin leaves the count unchanged → allowed', () => {
    expect(() => assertNotLastAdmin(locked([['a1', 'ADMIN', 'DISABLED']]), 'a1')).not.toThrow();
    expect(() => assertNotLastAdmin(locked([['u1', 'USER', 'ACTIVE']]), 'u1')).not.toThrow();
  });
});
