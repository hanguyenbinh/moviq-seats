import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { UserReads } from '../user-reads';
import { presentUser } from './present-user';

/** GET /admin/users/:id: the user with `detailsVersion`; `ETag: "<detailsVersion>"` (R§13). */
export class GetUserQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: UserReads,
  ) {}

  async execute(id: string) {
    const row = await this.reads.find(this.uow.read(), id);
    if (!row) throw new DomainError('NOT_FOUND');
    return { body: presentUser(row), etag: `"${row.detailsVersion}"` };
  }
}
