import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDateTime } from '../i18n/format';
import { BulkBar } from './components/BulkBar';
import { DataTable, type Column } from './components/DataTable';
import { FilterBar, type FilterField } from './components/FilterBar';
import { exportQuery, listQuery, useListParams } from './params';
import { UserDrawer } from './UserDrawer';
import { describeError, nameList, useAdminAction, useAdminGet, useBulkReport, useExport, type BulkResult, type Page } from './useAdmin';

export interface UserRow {
  id: string;
  name: string | null;
  email: string;
  role: 'USER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED' | 'DELETED';
  createdAt: string;
}

type BulkAction = 'disable' | 'enable' | 'delete';

const FILTERS = ['q', 'role', 'status', 'createdFrom', 'createdTo'] as const;
const SORTS = ['name', 'email', 'createdAt'] as const;

/** `/admin/users[/:id]` (US11 11b, FR-030, FR-035): list, filters in the URL, bulk actions, CSV, drawer. */
export function UsersPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = useListParams({ filters: FILTERS, sorts: SORTS });
  const query = listQuery(params);
  const list = useAdminGet<Page<UserRow>>(`/api/admin/users?${query}`);
  const action = useAdminAction();
  const report = useBulkReport();
  const exportCsv = useExport();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<BulkAction | null>(null);

  // A new page, filter or sort is a new selection.
  useEffect(() => setSelected(new Set()), [query]);

  const label = (u: UserRow) => u.name ?? t('admin.deletedUser');
  const rows = list.state === 'ready' ? list.data.items : [];
  const chosen = rows.filter((u) => selected.has(u.id));

  const fields = useMemo<FilterField[]>(
    () => [
      { name: 'q', label: t('admin.users.filters.q'), type: 'text' },
      { name: 'role', label: t('admin.users.filters.role'), type: 'select', options: (['USER', 'ADMIN'] as const).map((v) => ({ value: v, label: t(`admin.users.role.${v}`) })) },
      {
        name: 'status',
        label: t('admin.users.filters.status'),
        type: 'select',
        options: (['ACTIVE', 'DISABLED', 'DELETED'] as const).map((v) => ({ value: v, label: t(`admin.users.status.${v}`) })),
      },
      { name: 'createdFrom', label: t('admin.users.filters.createdFrom'), type: 'date' },
      { name: 'createdTo', label: t('admin.users.filters.createdTo'), type: 'date' },
    ],
    [t],
  );

  const columns: Column<UserRow>[] = [
    { key: 'name', header: t('admin.users.col.name'), sortKey: 'name', render: (u) => <Link to={`/admin/users/${u.id}${search}`}>{label(u)}</Link> },
    { key: 'email', header: t('admin.users.col.email'), sortKey: 'email', render: (u) => u.email },
    { key: 'role', header: t('admin.users.col.role'), render: (u) => t(`admin.users.role.${u.role}`) },
    { key: 'status', header: t('admin.users.col.status'), render: (u) => t(`admin.users.status.${u.status}`) },
    { key: 'createdAt', header: t('admin.users.col.createdAt'), sortKey: 'createdAt', render: (u) => formatDateTime(u.createdAt, i18n.language) },
  ];

  async function runBulk() {
    if (!pending) return;
    const body = { action: pending, ids: chosen.map((u) => u.id) };
    setPending(null);
    try {
      const res = await action.run<{ results: BulkResult[] }>('POST', '/api/admin/users/bulk', { body });
      report(res.results);
      setSelected(new Set());
      list.reload();
    } catch (e) {
      action.fail(e);
    }
  }

  const names = nameList(chosen.map(label));

  return (
    <section className="admin-page">
      <header className="admin-page-head">
        <h1>{t('admin.users.title')}</h1>
        <div className="admin-actions">
          <button type="button" onClick={() => setCreating(true)}>
            {t('admin.users.new')}
          </button>
          <button type="button" onClick={() => void exportCsv('/api/admin/users/export.csv', exportQuery(params), 'users.csv')}>
            {t('admin.export.button')}
          </button>
        </div>
      </header>
      <FilterBar fields={fields} values={params.values} onApply={params.setFilters} />
      {selected.size > 0 ? (
        <BulkBar count={selected.size}>
          {(['disable', 'enable', 'delete'] as const).map((a) => (
            <button key={a} type="button" onClick={() => setPending(a)}>
              {t(`admin.users.bulk.${a}`)}
            </button>
          ))}
        </BulkBar>
      ) : null}
      <DataTable
        caption={t('admin.users.title')}
        columns={columns}
        rows={rows}
        rowId={(u) => u.id}
        rowLabel={label}
        state={list.state}
        error={list.state === 'error' ? describeError(t, list.error) : undefined}
        onRetry={list.reload}
        selected={selected}
        onSelect={setSelected}
        sort={params.sort}
        onSort={params.setSort}
        paging={{
          page: params.page,
          pageSize: params.pageSize,
          total: list.state === 'ready' ? list.data.total : 0,
          onPage: params.setPage,
          onPageSize: params.setPageSize,
        }}
      />
      <ConfirmDialog
        open={pending !== null}
        title={pending ? t(`admin.users.confirm.${pending}.title`, { count: chosen.length }) : ''}
        message={pending ? t(`admin.users.confirm.${pending}.message`, { names }) : ''}
        confirmLabel={pending ? t(`admin.users.confirm.${pending}.confirm`) : ''}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void runBulk()}
        onCancel={() => setPending(null)}
      />
      {creating ? <UserDrawer userId={null} onClose={() => setCreating(false)} onChanged={list.reload} /> : null}
      {id ? <UserDrawer userId={id} onClose={() => navigate({ pathname: '/admin/users', search })} onChanged={list.reload} /> : null}
    </section>
  );
}
