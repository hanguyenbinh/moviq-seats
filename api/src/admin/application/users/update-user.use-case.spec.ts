import { AdminWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { ProfilePatch } from '../../../identity/domain/user';
import { UpdateUserUseCase } from './update-user.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T088: PATCH /admin/users/:id — check order 404 → 428 → 412 → 409 (R§12), SELF_ACTION before LAST_ADMIN (R§13). */
describe('UpdateUserUseCase', () => {
  let w: AdminWorld;
  let useCase: UpdateUserUseCase;
  const run = (id: string, patch: ProfilePatch, ifMatch: number | null = 1) =>
    w.uow.write((tx) => useCase.execute(tx, { id, ifMatch: ifMatch ?? undefined, patch: useCase.prepare(patch), actor: w.actor, requestId: 'req-1' }));

  beforeEach(() => {
    w = new AdminWorld();
    useCase = new UpdateUserUseCase(w.uow, w.users, w.outbox, w.audit, w.authCache);
    w.user('u1', { name: 'Lan', email: 'lan@x.co', detailsVersion: 1, version: 4 });
  });

  it('happy: name and email → details_version + 1, UserUpdated, redacted audit, auth cache raised after commit', async () => {
    const res = await run('u1', { name: ' Lan B ', email: 'b@x.co' });
    expect(res).toEqual({ id: 'u1', detailsVersion: 2, changed: true });
    expect(w.users.get('u1')).toMatchObject({ name: 'Lan B', email: 'b@x.co', detailsVersion: 2, version: 5, tokenVersion: 1 });
    expect(w.outbox.messages).toEqual([
      { type: 'UserUpdated', aggregateType: 'user', aggregateId: 'u1', data: {}, aggregateVersion: 5, correlationId: 'req-1' },
    ]);
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        action: 'USER_UPDATE',
        targetId: 'u1',
        before: { name: '<redacted>', email: '<redacted>', role: 'USER' },
        after: { name: '<redacted>', email: '<redacted>', role: 'USER' },
      }),
    ]);
    expect(w.authCache.calls).toEqual([{ userId: 'u1', version: 5 }]);
    expect(w.uow.lockedUsers).toEqual([{ ids: ['a1', 'u1'], mode: 'update' }]);
  });

  it('happy: a role change revokes the target tokens and shows the new role in the audit', async () => {
    await run('u1', { role: 'ADMIN' });
    expect(w.users.get('u1')).toMatchObject({ role: 'ADMIN', tokenVersion: 2 });
    expect(w.auditRepo.rows[0]).toMatchObject({ before: expect.objectContaining({ role: 'USER' }), after: expect.objectContaining({ role: 'ADMIN' }) });
  });

  it('happy: demoting another admin locks every ADMIN row with the actor and the target (R§4)', async () => {
    w.user('a2', { role: 'ADMIN' });
    w.user('a3', { role: 'ADMIN' });
    await run('a2', { role: 'USER' });
    expect(w.batchIds()).toEqual(['a1', 'a2', 'a3']);
    expect(w.users.get('a2')).toMatchObject({ role: 'USER', tokenVersion: 2 });
  });

  it('edge: a self rename is allowed; a self "role: ADMIN" that changes nothing is a no-op, not SELF_ACTION', async () => {
    await run('a1', { name: 'Root' }, 1);
    expect(w.users.get('a1').name).toBe('Root');
    w.auditRepo.rows = [];
    const res = await run('a1', { role: 'ADMIN' }, 2);
    expect(res.changed).toBe(false);
  });

  it('negative: demoting yourself → SELF_ACTION (before LAST_ADMIN, even as the only admin)', async () => {
    expect(await codeOf(run('a1', { role: 'USER' }))).toBe('SELF_ACTION');
    expect(w.users.get('a1').role).toBe('ADMIN');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: check order 404 → 428 → 412 → 409', async () => {
    expect(await codeOf(run('nope', { name: 'X' }, null))).toBe('NOT_FOUND');
    expect(await codeOf(run('u1', { name: 'X' }, null))).toBe('PRECONDITION_REQUIRED');
    expect(await codeOf(run('u1', { name: 'X' }, 7))).toBe('VERSION_CONFLICT');
    w.user('d1', { status: 'DELETED' });
    expect(await codeOf(run('d1', { name: 'X' }, 7))).toBe('VERSION_CONFLICT');
    expect(await codeOf(run('d1', { name: 'X' }, 1))).toBe('USER_DELETED');
    expect(w.auditRepo.rows).toEqual([]);
  });

  it('negative: an email in use by another user → EMAIL_TAKEN', async () => {
    w.user('u2', { email: 'taken@x.co' });
    expect(await codeOf(run('u1', { email: 'Taken@x.co' }))).toBe('EMAIL_TAKEN');
  });

  it('negative: a revoked actor → UNAUTHENTICATED', async () => {
    w.user('a1', { role: 'ADMIN', tokenVersion: 9 });
    expect(await codeOf(run('u1', { name: 'X' }))).toBe('UNAUTHENTICATED');
  });

  it('edge: the same values → no change, no audit row, no outbox event, no auth cache call', async () => {
    const res = await run('u1', { name: 'Lan', email: 'lan@x.co', role: 'USER' });
    expect(res).toEqual({ id: 'u1', detailsVersion: 1, changed: false });
    expect(w.users.saves).toBe(0);
    expect([w.auditRepo.rows, w.outbox.messages, w.authCache.calls]).toEqual([[], [], []]);
  });

  it('validation: prepare needs one field and valid values', () => {
    expect(() => useCase.prepare({})).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(useCase.prepare({ name: ' Ann ' })).toEqual({ name: 'Ann' });
  });
});
