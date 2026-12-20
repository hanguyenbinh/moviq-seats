import { LockMode } from '@mikro-orm/core';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { Clock } from '../../application/clock';
import { OutboxMessage, OutboxOps, OutboxWriter } from '../../application/outbox';
import { ConsumerName } from '../../application/subscriptions';
import { Tx } from '../../application/unit-of-work';
import { emOf } from '../db/em-of';
import { OutboxDeliveryEntity } from '../persistence/outbox-delivery.entity';
import { OutboxEventEntity } from '../persistence/outbox-event.entity';

const RETENTION_MS = 7 * 24 * 3600 * 1000;
const RETENTION_BATCH = 500;
/** One run ends after this long even when events remain; the next hourly run continues (R§7). */
const RETENTION_BUDGET_MS = 30_000;
const OUTBOX_ID = /^\d{1,18}$/;

export interface RetentionOptions {
  /** Aborts when the scheduler lease is lost: the run stops after its current event. */
  signal?: AbortSignal;
  budgetMs?: number;
}

/** Writes outbox_event + one outbox_delivery per subscribed consumer in the caller's tx (R§7; T032). */
export class OutboxRepository implements OutboxWriter {
  constructor(
    private readonly subscribers: (m: Pick<OutboxMessage, 'type' | 'data'>) => ConsumerName[],
    private readonly clock: Clock,
  ) {}

  async append(tx: Tx, message: OutboxMessage): Promise<void> {
    const em = emOf(tx);
    const consumers = this.subscribers(message);
    const now = this.clock.now();
    const event = em.create(OutboxEventEntity, {
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      type: message.type,
      payload: {
        v: 1,
        data: message.data,
        meta: { correlationId: message.correlationId, aggregateVersion: message.aggregateVersion },
      },
      occurredAt: now,
      pendingDeliveries: consumers.length,
      doneAt: consumers.length === 0 ? now : null,
    });
    await em.flush();
    for (const consumer of consumers) {
      em.create(OutboxDeliveryEntity, { outboxId: event.id, consumer, availableAt: now });
    }
    await em.flush();
  }
}

/** Admin retry and retention (R§7; T032). Each runs in its own tx on the write pool. */
export class OutboxOpsRepository implements OutboxOps {
  constructor(
    private readonly orm: MikroORM,
    private readonly clock: Clock,
  ) {}

  async resetDelivery(outboxId: string, consumer: string): Promise<'reset' | 'not-found' | 'not-failed'> {
    if (!OUTBOX_ID.test(outboxId)) return 'not-found';
    return this.orm.em.fork().transactional((em) => this.reset(em, outboxId, consumer));
  }

  async resetDeliveryIn(tx: Tx, outboxId: string, consumer: string): Promise<'reset' | 'not-found' | 'not-failed'> {
    if (!OUTBOX_ID.test(outboxId)) return 'not-found';
    return this.reset(emOf(tx), outboxId, consumer);
  }

  private async reset(em: EntityManager, outboxId: string, consumer: string): Promise<'reset' | 'not-found' | 'not-failed'> {
    // Delivery first, then the event: the order the ack uses (R§7).
    const d = await em.findOne(OutboxDeliveryEntity, { outboxId, consumer }, { lockMode: LockMode.PESSIMISTIC_WRITE });
    if (!d) return 'not-found';
    if (!d.deadAt) return 'not-failed';
    const ev = await em.findOneOrFail(OutboxEventEntity, outboxId, { lockMode: LockMode.PESSIMISTIC_WRITE });
    d.deadAt = null;
    d.attempts = 0;
    d.firstFailedAt = null;
    d.leaseToken = null;
    d.availableAt = this.clock.now();
    ev.pendingDeliveries += 1;
    ev.doneAt = null;
    return 'reset';
  }

  /**
   * Deletes every event whose `done_at` is older than 7 days and that has no dead delivery (R§7, CT-23), batch by batch
   * until a short batch, no progress, the time budget or the lease signal ends the run. Returns the count deleted.
   */
  async runRetention(now: Date = this.clock.now(), opts: RetentionOptions = {}): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION_MS);
    const deadline = Date.now() + (opts.budgetMs ?? RETENTION_BUDGET_MS);
    let deleted = 0;
    while (!opts.signal?.aborted && Date.now() < deadline) {
      const ids = await this.candidateIds(cutoff, RETENTION_BATCH);
      let batchDeleted = 0;
      for (const id of ids) {
        if (opts.signal?.aborted) break;
        batchDeleted += await this.deleteIfDeletable(id, cutoff);
      }
      deleted += batchDeleted;
      // A short batch is the end; a full batch that deleted nothing would only be read again.
      if (ids.length < RETENTION_BATCH || batchDeleted === 0) break;
    }
    return deleted;
  }

  /** Oldest events past the cutoff without a dead delivery: dead-parked rows never fill a batch (CT-23). */
  protected async candidateIds(cutoff: Date, limit: number): Promise<string[]> {
    const em = this.orm.em.fork();
    const dead = em.createQueryBuilder(OutboxDeliveryEntity, 'd').select('d.outboxId').where({ deadAt: { $ne: null } });
    const rows = await em
      .createQueryBuilder(OutboxEventEntity, 'e')
      .select('e.id')
      .where({ doneAt: { $lt: cutoff }, id: { $nin: dead.getKnexQuery() } })
      .orderBy({ id: 'asc' })
      .limit(limit)
      .execute<Array<{ id: string }>>('all');
    return rows.map((r) => String(r.id));
  }

  /** One event in its own tx: re-checked under the row lock, because a delivery may have died since the batch query. */
  protected async deleteIfDeletable(id: string, cutoff: Date): Promise<number> {
    return this.orm.em.fork().transactional(async (em) => {
      const ev = await em.findOne(OutboxEventEntity, { id, doneAt: { $lt: cutoff } }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!ev) return 0;
      // Dead rows stay until an admin retries them (CT-23).
      if ((await em.count(OutboxDeliveryEntity, { outboxId: id, deadAt: { $ne: null } })) > 0) return 0;
      return em.nativeDelete(OutboxEventEntity, { id }); // cascades deliveries and inbox
    });
  }
}
