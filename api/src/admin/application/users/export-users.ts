import { REDACTED } from '../audit';
import { CsvSpec } from '../csv';
import { UserFilters, UserListRow, UserReads, UserSort } from '../user-reads';

/** GET /admin/users/export.csv (R§13): the list's filters and order, one `EXPORT` audit row. */
export function usersCsvSpec(
  reads: UserReads,
  p: { filters: UserFilters; sort: UserSort; lang: 'en' | 'vi'; actorId: string; requestId: string },
): CsvSpec<UserListRow> {
  const { q, role, status, createdFrom, createdTo } = p.filters;
  return {
    table: 'users',
    lang: p.lang,
    fileName: 'users.csv',
    probe: (scope, limit) => reads.countUpTo(scope, p.filters, limit),
    slice: (scope, offset, limit) => reads.slice(scope, p.filters, p.sort, offset, limit),
    cells: (r, labels) => [r.id, r.status === 'DELETED' ? labels.deleted : r.name, r.email, r.role, r.status, r.createdAt.toISOString()],
    audit: {
      actorId: p.actorId,
      action: 'EXPORT',
      targetType: 'users',
      targetId: null,
      before: null,
      after: {
        // The search text may be a name or an email: it never reaches the audit table.
        filters: {
          ...(q === undefined ? {} : { q: REDACTED }),
          ...(role ? { role } : {}),
          ...(status ? { status } : {}),
          ...(createdFrom ? { createdFrom: createdFrom.toISOString() } : {}),
          ...(createdTo ? { createdTo: createdTo.toISOString() } : {}),
        },
        sort: `${p.sort.field}:${p.sort.dir}`,
        lang: p.lang,
      },
      requestId: p.requestId,
    },
  };
}
