import { FakeIds } from '../../../test/support/fakes';
import { FakeAuditRepository } from '../../../test/support/fakes/admin';
import { FakeUnitOfWork } from '../../../test/support/fakes';
import { Hooks } from '../../shared/application/hooks';
import { Audit, REDACTED, redact } from './audit';

/** T096: audit rows in the caller's tx with `before` / `after` redacted (data-model.md admin_audit, R§13). */
describe('Audit', () => {
  it('happy: record writes one row with id, actor, target, request id and redacted values', async () => {
    const repo = new FakeAuditRepository();
    const audit = new Audit(repo, new FakeIds(), { point: async () => undefined });
    await new FakeUnitOfWork().write((tx) =>
      audit.record(tx, {
        actorId: 'a1',
        action: 'USER_UPDATE',
        targetType: 'user',
        targetId: 'u1',
        before: { name: 'Lan', email: 'lan@x.co', role: 'USER' },
        after: { name: 'Lan B', email: 'b@x.co', role: 'ADMIN' },
        requestId: 'req-1',
      }),
    );
    expect(repo.rows).toEqual([
      {
        id: expect.any(String),
        actorId: 'a1',
        action: 'USER_UPDATE',
        targetType: 'user',
        targetId: 'u1',
        before: { name: REDACTED, email: REDACTED, role: 'USER' },
        after: { name: REDACTED, email: REDACTED, role: 'ADMIN' },
        requestId: 'req-1',
      },
    ]);
  });

  it('happy: the afterAuditInsert point runs after the insert (FR-034 test hook)', async () => {
    const repo = new FakeAuditRepository();
    const seen: number[] = [];
    const hooks: Hooks = {
      point: async (name) => {
        if (name === 'afterAuditInsert') seen.push(repo.rows.length);
      },
    };
    await new FakeUnitOfWork().write((tx) =>
      new Audit(repo, new FakeIds(), hooks).record(tx, { actorId: 'a', action: 'EXPORT', targetType: 'users', targetId: null, requestId: 'r' }),
    );
    expect(seen).toEqual([1]);
  });

  it('negative: a throw from the hook rolls the tx back (no effect, FR-034)', async () => {
    const repo = new FakeAuditRepository();
    const uow = new FakeUnitOfWork();
    const hooks: Hooks = {
      point: async () => {
        throw new Error('boom');
      },
    };
    await expect(
      uow.write((tx) => new Audit(repo, new FakeIds(), hooks).record(tx, { actorId: 'a', action: 'EXPORT', targetType: 'users', targetId: null, requestId: 'r' })),
    ).rejects.toThrow('boom');
    expect(uow.rollbacks).toBe(1);
  });

  it('edge: redact hides name, email and every password field at any depth; absent stays null', () => {
    expect(redact(undefined)).toBeNull();
    expect(redact(null)).toBeNull();
    expect(
      redact({
        status: 'ACTIVE',
        temporaryPassword: 'secret',
        passwordHash: 'h',
        password: 'p',
        nested: { email: 'a@b.co', keep: 1, list: [{ name: 'X', id: 'i' }] },
      }),
    ).toEqual({
      status: 'ACTIVE',
      temporaryPassword: REDACTED,
      passwordHash: REDACTED,
      password: REDACTED,
      nested: { email: REDACTED, keep: 1, list: [{ name: REDACTED, id: 'i' }] },
    });
  });
});
