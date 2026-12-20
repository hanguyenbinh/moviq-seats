import { AdminWorld } from '../../../../test/support/fakes/admin';
import { readLocked, readTarget } from './user-batch';

/** T097: the target reads of an admin user write: a missing row is NOT_FOUND (R§12). */
describe('readTarget / readLocked', () => {
  it('happy: a user is returned; negative: an unknown id → NOT_FOUND, before and under the lock', async () => {
    const w = new AdminWorld();
    w.user('u1');
    expect((await readTarget(w.uow, w.users, 'u1')).snapshot().id).toBe('u1');
    await expect(readTarget(w.uow, w.users, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(w.uow.write((tx) => readLocked(tx, w.users, 'u1').then((u) => u.snapshot().id))).resolves.toBe('u1');
    await expect(w.uow.write((tx) => readLocked(tx, w.users, 'nope'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
