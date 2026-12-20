import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDateTime } from '../i18n/format';
import { BulkBar } from './components/BulkBar';
import { DataTable, type Column } from './components/DataTable';
import { EventDrawer } from './EventDrawer';
import { FilterBar, type FilterField } from './components/FilterBar';
import { exportQuery, listQuery, useListParams } from './params';
import { describeError, nameList, useAdminAction, useAdminGet, useBulkReport, useExport, type BulkResult, type Page } from './useAdmin';

export interface EventRow {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  organizerName: string;
  fillRate: number;
}

const FILTERS = ['q', 'status', 'from', 'to', 'organizerId', 'full', 'hasWaitlist'] as const;
const SORTS = ['startsAt', 'createdAt', 'title', 'fillRate'] as const;
/** contracts §Admin: `POST /admin/events/bulk-cancel` takes 1–50 ids. */
const BULK_CANCEL_MAX = 50;

/** `/admin/events[/:id]` (US11 11c, FR-031, FR-035): list, filters in the URL, bulk cancel, CSV, drawer. */
export function EventsPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const { search } = useLocation();
  const navigate = useNavigate();
  const params = useListParams({ filters: FILTERS, sorts: SORTS });
  const query = listQuery(params);
  const list = useAdminGet<Page<EventRow>>(`/api/admin/events?${query}`);
  const action = useAdminAction();
  const report = useBulkReport();
  const exportCsv = useExport();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // A new page, filter or sort is a new selection.
  useEffect(() => setSelected(new Set()), [query]);

  const rows = list.state === 'ready' ? list.data.items : [];
  const chosen = rows.filter((e) => selected.has(e.id));
  const tooMany = selected.size > BULK_CANCEL_MAX;

  const fields = useMemo<FilterField[]>(
    () => [
      { name: 'q', label: t('admin.events.filters.q'), type: 'text' },
      {
        name: 'status',
        label: t('admin.events.filters.status'),
        type: 'select',
        options: (['upcoming', 'past', 'cancelled'] as const).map((v) => ({ value: v, label: t(`admin.events.filters.${v}`) })),
      },
      { name: 'from', label: t('admin.events.filters.from'), type: 'date' },
      { name: 'to', label: t('admin.events.filters.to'), type: 'date' },
      { name: 'organizerId', label: t('admin.events.filters.organizerId'), type: 'text' },
      { name: 'full', label: t('admin.events.filters.full'), type: 'checkbox' },
      { name: 'hasWaitlist', label: t('admin.events.filters.hasWaitlist'), type: 'checkbox' },
    ],
    [t],
  );

  const columns: Column<EventRow>[] = [
    { key: 'title', header: t('admin.events.col.title'), sortKey: 'title', render: (e) => <Link to={`/admin/events/${e.id}${search}`}>{e.title}</Link> },
    { key: 'startsAt', header: t('admin.events.col.startsAt'), sortKey: 'startsAt', render: (e) => formatDateTime(e.startsAt, i18n.language) },
    { key: 'organizer', header: t('admin.events.col.organizer'), render: (e) => e.organizerName },
    { key: 'seats', header: t('admin.events.col.seats'), render: (e) => `${e.confirmedCount} / ${e.capacity}` },
    { key: 'waitlist', header: t('admin.events.col.waitlist'), render: (e) => e.waitlistCount },
    { key: 'status', header: t('admin.events.col.status'), render: (e) => t(`admin.events.state.${e.status}`, { defaultValue: e.status }) },
    { key: 'fillRate', header: t('admin.events.col.fillRate'), sortKey: 'fillRate', render: (e) => t('admin.dashboard.fillRate', { rate: e.fillRate }) },
  ];

  async function runBulkCancel() {
    const ids = chosen.map((e) => e.id);
    setConfirming(false);
    try {
      const res = await action.run<{ results: BulkResult[] }>('POST', '/api/admin/events/bulk-cancel', { body: { ids } });
      report(res.results);
      setSelected(new Set());
      list.reload();
    } catch (e) {
      action.fail(e);
    }
  }

  return (
    <section className="admin-page">
      <header className="admin-page-head">
        <h1>{t('admin.events.title')}</h1>
        <div className="admin-actions">
          <button type="button" onClick={() => setCreating(true)}>
            {t('admin.events.new')}
          </button>
          <button type="button" onClick={() => void exportCsv('/api/admin/events/export.csv', exportQuery(params), 'events.csv')}>
            {t('admin.export.button')}
          </button>
        </div>
      </header>
      <FilterBar fields={fields} values={params.values} onApply={params.setFilters} />
      {selected.size > 0 ? (
        <BulkBar count={selected.size}>
          <button type="button" disabled={tooMany} onClick={() => setConfirming(true)}>
            {t('admin.events.bulk.cancel')}
          </button>
          {tooMany ? <span>{t('admin.bulk.tooMany', { max: BULK_CANCEL_MAX })}</span> : null}
        </BulkBar>
      ) : null}
      <DataTable
        caption={t('admin.events.title')}
        columns={columns}
        rows={rows}
        rowId={(e) => e.id}
        rowLabel={(e) => e.title}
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
        open={confirming}
        title={t('admin.events.confirm.cancel.title', { count: chosen.length })}
        message={t('admin.events.confirm.cancel.message', { names: nameList(chosen.map((e) => e.title)) })}
        confirmLabel={t('admin.events.confirm.cancel.confirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void runBulkCancel()}
        onCancel={() => setConfirming(false)}
      />
      {creating ? <EventDrawer eventId={null} onClose={() => setCreating(false)} onChanged={list.reload} /> : null}
      {id ? <EventDrawer eventId={id} onClose={() => navigate({ pathname: '/admin/events', search })} onChanged={list.reload} /> : null}
    </section>
  );
}
