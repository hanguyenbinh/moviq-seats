import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../i18n/format';
import { DataTable, type Column } from './components/DataTable';
import { FilterBar, type FilterField } from './components/FilterBar';
import { filterQuery, useListParams } from './params';
import { describeError, useCursorList } from './useAdmin';

interface AuditItem {
  id: string;
  actorId: string;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  requestId: string;
  createdAt: string;
}

const FILTERS = ['actorId', 'action', 'targetType', 'targetId', 'from', 'to'] as const;
const LIMIT = '50';

/** Values are shown as stored: the server already redacted name and email (FR-034). */
const show = (v: unknown) => (v === null || v === undefined ? '—' : JSON.stringify(v));

const auditId = (a: AuditItem): string => a.id;

/** `/admin/audit` (US11 11f, FR-034): who did what to which record, before → after; cursor pages, filters in the URL. */
export function AuditPage() {
  const { t, i18n } = useTranslation();
  const params = useListParams({ filters: FILTERS });
  const query = useMemo(() => {
    const q = filterQuery(params.values);
    q.set('limit', LIMIT);
    return q.toString();
  }, [params.values]);
  const list = useCursorList<AuditItem>('/api/admin/audit', query, auditId);

  const fields = useMemo<FilterField[]>(
    () => FILTERS.map((name) => ({ name, label: t(`admin.audit.filters.${name}`), type: name === 'from' || name === 'to' ? 'date' : 'text' })),
    [t],
  );

  const columns: Column<AuditItem>[] = [
    { key: 'createdAt', header: t('admin.audit.col.createdAt'), render: (a) => formatDateTime(a.createdAt, i18n.language) },
    { key: 'actor', header: t('admin.audit.col.actor'), render: (a) => a.actorName ?? a.actorId },
    { key: 'action', header: t('admin.audit.col.action'), render: (a) => a.action },
    { key: 'target', header: t('admin.audit.col.target'), render: (a) => `${a.targetType} ${a.targetId}` },
    {
      key: 'change',
      header: t('admin.audit.col.change'),
      render: (a) => (
        <>
          <code>{show(a.before)}</code> → <code>{show(a.after)}</code>
        </>
      ),
    },
    { key: 'requestId', header: t('admin.audit.col.requestId'), render: (a) => a.requestId },
  ];

  return (
    <section className="admin-page">
      <h1>{t('admin.audit.title')}</h1>
      <FilterBar fields={fields} values={params.values} onApply={params.setFilters} />
      <DataTable
        caption={t('admin.audit.title')}
        columns={columns}
        rows={list.items}
        rowId={(a) => a.id}
        rowLabel={(a) => a.action}
        state={list.state}
        error={list.error ? describeError(t, list.error) : undefined}
        onRetry={list.reload}
        hasMore={list.hasMore}
        onLoadMore={() => void list.loadMore()}
      />
    </section>
  );
}
