import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { DeliveryFilters, DeliveryKey, OpsReads } from '../ops-reads';

export interface DeliveryItem {
  outboxId: string;
  consumer: string;
  type: string;
  aggregateId: string;
  occurredAt: string;
  attempts: number;
  lastError: string | null;
  availableAt: string;
  deliveredAt: string | null;
  deadAt: string | null;
}

/** GET /admin/outbox (contracts/api.md §Admin): cursor page of deliveries, no total (R§13). */
export class ListDeliveriesQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: OpsReads,
  ) {}

  async execute(p: { filters: DeliveryFilters; after?: DeliveryKey; limit: number }): Promise<{ items: DeliveryItem[]; next: DeliveryKey | null }> {
    // One row more than the page tells whether another page exists (R�13: cursor without total).
    const rows = await this.reads.deliveries(this.uow.read(), p.filters, p.after, p.limit + 1);
    const page = rows.slice(0, p.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        outboxId: r.outboxId,
        consumer: r.consumer,
        type: r.type,
        aggregateId: r.aggregateId,
        occurredAt: r.occurredAt.toISOString(),
        attempts: r.attempts,
        lastError: r.lastError,
        availableAt: r.availableAt.toISOString(),
        deliveredAt: r.deliveredAt?.toISOString() ?? null,
        deadAt: r.deadAt?.toISOString() ?? null,
      })),
      next: rows.length > p.limit ? { outboxId: last.outboxId, consumer: last.consumer } : null,
    };
  }
}
