import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AdminEventReads, EventRegistrationParams } from '../event-reads';
import { presentEventRegistration } from './present-event';

/** GET /admin/events/:id/registrations (contracts/api.md §Admin): page with name and email; deleted users as `name: null`. */
export class ListEventRegistrationsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: AdminEventReads,
  ) {}

  async execute(eventId: string, params: EventRegistrationParams) {
    const res = await this.reads.registrations(this.uow.read(), eventId, params);
    if (!res) throw new DomainError('NOT_FOUND');
    return { items: res.rows.map(presentEventRegistration), page: params.page, pageSize: params.pageSize, total: res.total };
  }
}
