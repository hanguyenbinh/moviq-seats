import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AdminEventReads } from '../event-reads';
import { presentPromotion } from './present-event';

/** GET /admin/events/:id/promotions (FR-032): the promotion history of an event, newest first. */
export class ListPromotionsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: AdminEventReads,
  ) {}

  async execute(eventId: string, params: { page: number; pageSize: number }) {
    const res = await this.reads.promotions(this.uow.read(), eventId, params);
    if (!res) throw new DomainError('NOT_FOUND');
    return { items: res.rows.map(presentPromotion), page: params.page, pageSize: params.pageSize, total: res.total };
  }
}
