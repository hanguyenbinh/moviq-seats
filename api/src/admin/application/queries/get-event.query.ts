import { Clock } from '../../../shared/application/clock';
import { ReadScope, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { AdminEventReads } from '../event-reads';
import { presentAdminEventDetail } from './present-event';

/** GET /admin/events/:id: the event with `version` and `detailsVersion`; `ETag: "<detailsVersion>"` (R§13). */
export class AdminGetEventQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: AdminEventReads,
    private readonly clock: Clock,
  ) {}

  async execute(id: string) {
    const row = await this.reads.find(this.uow.read(), id);
    if (!row) throw new DomainError('NOT_FOUND');
    return { body: presentAdminEventDetail(row, this.clock.now()), etag: `"${row.detailsVersion}"` };
  }

  /**
   * The PATCH answer `{event, promotedUserIds, promotedNames}`: names are read, never stored (R§5). The first response
   * passes the effect tx as `scope`; a replay reads again from the read pool (default).
   */
  async afterUpdate(id: string, promotedUserIds: string[], scope: ReadScope = this.uow.read()) {
    const row = await this.reads.find(scope, id);
    if (!row) throw new DomainError('NOT_FOUND');
    const names = await this.reads.userNames(scope, promotedUserIds);
    return {
      event: presentAdminEventDetail(row, this.clock.now()),
      promotedUserIds,
      promotedNames: promotedUserIds.map((u) => {
        const n = names.get(u);
        return n && n.status !== 'DELETED' ? n.name : null;
      }),
    };
  }
}
