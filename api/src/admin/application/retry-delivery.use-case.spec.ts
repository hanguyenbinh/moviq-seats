import { AdminWorld, FakeOutboxOps } from '../../../test/support/fakes/admin';
import { DomainError } from '../../shared/domain/domain-error';
import { RetryDeliveryUseCase } from './retry-delivery.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T101: POST /admin/outbox/:outboxId/:consumer/retry (R§7 admin retry; FR-034). */
describe('RetryDeliveryUseCase', () => {
  let w: AdminWorld;
  let ops: FakeOutboxOps;
  let useCase: RetryDeliveryUseCase;
  const run = (outboxId = '42', consumer = 'user-deletion') =>
    w.uow.write((tx) => useCase.execute(tx, { outboxId, consumer, actor: w.actor, requestId: 'req-1' }));
  beforeEach(() => {
    w = new AdminWorld();
    ops = new FakeOutboxOps();
    useCase = new RetryDeliveryUseCase(ops, w.audit);
  });

  it('happy: resets inside the caller tx and writes one OUTBOX_RETRY audit row', async () => {
    expect(await run()).toEqual({ outboxId: '42', consumer: 'user-deletion' });
    expect(ops.calls).toHaveLength(1);
    expect(ops.calls[0]).toEqual(expect.objectContaining({ outboxId: '42', consumer: 'user-deletion' }));
    expect(ops.calls[0].tx.kind).toBe('write');
    expect(w.auditRepo.rows).toEqual([
      expect.objectContaining({
        actorId: 'a1',
        action: 'OUTBOX_RETRY',
        targetType: 'outbox_delivery',
        targetId: '42:user-deletion',
        before: { status: 'dead' },
        after: { status: 'pending' },
        requestId: 'req-1',
      }),
    ]);
  });

  it('negative: a delivery that is not dead → NOT_FAILED, no audit row', async () => {
    ops.result = 'not-failed';
    expect(await codeOf(run())).toBe('NOT_FAILED');
    expect(w.auditRepo.rows).toHaveLength(0);
    expect(w.uow.rollbacks).toBe(1);
  });

  it('negative: an unknown delivery → NOT_FOUND, no audit row', async () => {
    ops.result = 'not-found';
    expect(await codeOf(run('abc', 'x'))).toBe('NOT_FOUND');
    expect(w.auditRepo.rows).toHaveLength(0);
  });

  it('negative: a disabled admin is re-checked under the user lock → UNAUTHENTICATED, nothing reset, no audit row (R§4)', async () => {
    w.user('a1', { status: 'DISABLED', role: 'ADMIN' });
    expect(await codeOf(run())).toBe('UNAUTHENTICATED');
    expect(ops.calls).toHaveLength(0);
    expect(w.auditRepo.rows).toHaveLength(0);
  });

  it('negative: a demoted admin (role USER) → UNAUTHENTICATED, nothing reset (R§4)', async () => {
    w.user('a1', { status: 'ACTIVE', role: 'USER' });
    expect(await codeOf(run())).toBe('UNAUTHENTICATED');
    expect(ops.calls).toHaveLength(0);
  });

  it('happy: the actor is locked FOR SHARE before the delivery is reset', async () => {
    await run();
    expect(w.uow.lockedUsers).toEqual([expect.objectContaining({ ids: ['a1'], mode: 'share' })]);
  });
});
