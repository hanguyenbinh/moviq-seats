import { OutboxOps } from '../../shared/application/outbox';
import { Tx } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { Audit } from './audit';
import { lockAdminSet } from './events/event-batch';
import { AdminActor } from './users/user-batch';

/** POST /admin/outbox/:outboxId/:consumer/retry (R§7): a dead delivery becomes pending again; one audit row in the same tx.
 * Lock order (R§4): the caller's user row first, then the delivery row. */
export class RetryDeliveryUseCase {
  constructor(
    private readonly ops: OutboxOps,
    private readonly audit: Audit,
  ) {}

  async execute(tx: Tx, p: { outboxId: string; consumer: string; actor: AdminActor; requestId: string }): Promise<{ outboxId: string; consumer: string }> {
    // R§4: the one user lock batch (only the caller here), re-checked before any write: ACTIVE, same tv, role ADMIN.
    await lockAdminSet(tx, p.actor, []);
    const result = await this.ops.resetDeliveryIn(tx, p.outboxId, p.consumer);
    if (result === 'not-found') throw new DomainError('NOT_FOUND');
    if (result === 'not-failed') throw new DomainError('NOT_FAILED');
    await this.audit.record(tx, {
      actorId: p.actor.id,
      action: 'OUTBOX_RETRY',
      targetType: 'outbox_delivery',
      targetId: `${p.outboxId}:${p.consumer}`,
      before: { status: 'dead' },
      after: { status: 'pending' },
      requestId: p.requestId,
    });
    return { outboxId: p.outboxId, consumer: p.consumer };
  }
}
