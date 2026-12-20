import { Clock } from '../../../shared/application/clock';
import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { AdminEventReads, EventListParams } from '../event-reads';
import { presentAdminEvent } from './present-event';

/** GET /admin/events (contracts/api.md §Admin): offset page of events with fill rate and derived status. */
export class AdminListEventsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: AdminEventReads,
    private readonly clock: Clock,
  ) {}

  async execute(params: EventListParams) {
    const now = this.clock.now();
    const { rows, total } = await this.reads.list(this.uow.read(), params, now);
    return { items: rows.map((r) => presentAdminEvent(r, now)), page: params.page, pageSize: params.pageSize, total };
  }
}
