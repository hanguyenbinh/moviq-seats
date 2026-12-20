import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { UserReads, UserRegistrationParams } from '../user-reads';

/** GET /admin/users/:id/registrations (FR-030): offset page of the user's registrations. */
export class ListUserRegistrationsQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: UserReads,
  ) {}

  async execute(userId: string, params: UserRegistrationParams) {
    const res = await this.reads.registrations(this.uow.read(), userId, params);
    if (!res) throw new DomainError('NOT_FOUND');
    return {
      items: res.rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      page: params.page,
      pageSize: params.pageSize,
      total: res.total,
    };
  }
}
