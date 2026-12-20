import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { AuditFilters, AuditKey, OpsReads } from '../ops-reads';

export interface AuditItem {
  id: string;
  actorId: string;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string;
  createdAt: string;
}

/** GET /admin/audit (contracts/api.md §Admin): cursor page of audit rows, newest first, no total (R§13). */
export class ListAuditQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: OpsReads,
  ) {}

  async execute(p: { filters: AuditFilters; after?: AuditKey; limit: number }): Promise<{ items: AuditItem[]; next: AuditKey | null }> {
    // One row more than the page tells whether another page exists (R�13: cursor without total).
    const rows = await this.reads.audit(this.uow.read(), p.filters, p.after, p.limit + 1);
    const page = rows.slice(0, p.limit);
    return {
      items: page.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      next: rows.length > p.limit ? { id: page[page.length - 1].id } : null,
    };
  }
}
