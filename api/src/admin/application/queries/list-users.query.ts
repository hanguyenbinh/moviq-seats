import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { UserListParams, UserReads } from '../user-reads';
import { presentUser } from './present-user';

/** GET /admin/users (contracts/api.md §Admin): offset page of users, DELETED hidden unless `status=DELETED`. */
export class ListUsersQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: UserReads,
  ) {}

  async execute(params: UserListParams) {
    const { rows, total } = await this.reads.list(this.uow.read(), params);
    return { items: rows.map(presentUser), page: params.page, pageSize: params.pageSize, total };
  }
}
