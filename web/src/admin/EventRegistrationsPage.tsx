import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Field } from '../auth/form';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDateTime } from '../i18n/format';
import { BulkBar } from './components/BulkBar';
import { DataTable, type Column } from './components/DataTable';
import { FilterBar, type FilterField } from './components/FilterBar';
import { exportQuery, listQuery, useListParams } from './params';
import { describeError, nameList, useAdminAction, useAdminGet, useBulkReport, useExport, type BulkResult, type Page } from './useAdmin';

interface RegistrationRow {
  id: string;
  userId: string;
  name: string | null;
  email: string;
  status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
  position?: number;
  createdAt: string;
}

interface PromotionRow {
  registrationId: string;
  name: string | null;
  reason: string;
  createdAt: string;
}

const FILTERS = ['q', 'status'] as const;
const PROMO_PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Registrations of one event inside its drawer (US11 11d, FR-032): list with search and status filter, add a user,
 * remove one or many, CSV, promotion history. Its URL parameters are prefixed `reg…` so they never clash with the
 * list page behind the drawer.
 */
export function EventRegistrationsPage({ eventId }: { eventId: string }) {
  const { t, i18n } = useTranslation();
  const params = useListParams({ filters: FILTERS, prefix: 'reg' });
  const base = `/api/admin/events/${encodeURIComponent(eventId)}`;
  const query = listQuery(params);
  const list = useAdminGet<Page<RegistrationRow>>(`${base}/registrations?${query}`);
  const action = useAdminAction();
  const report = useBulkReport();
  const exportCsv = useExport();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<{ kind: 'one' | 'bulk'; rows: RegistrationRow[] } | null>(null);
  const [userId, setUserId] = useState('');
  const [userIdError, setUserIdError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const label = (r: RegistrationRow) => r.name ?? t('admin.deletedUser');
  const rows = list.state === 'ready' ? list.data.items : [];

  const fields = useMemo<FilterField[]>(
    () => [
      { name: 'q', label: t('admin.registrations.filters.q'), type: 'text' },
      {
        name: 'status',
        label: t('admin.registrations.filters.status'),
        type: 'select',
        options: (['CONFIRMED', 'WAITLISTED', 'CANCELLED'] as const).map((s) => ({ value: s, label: t(`admin.registrations.status.${s}`) })),
      },
    ],
    [t],
  );

  const columns: Column<RegistrationRow>[] = [
    { key: 'name', header: t('admin.registrations.col.name'), render: label },
    { key: 'email', header: t('admin.registrations.col.email'), render: (r) => r.email },
    {
      key: 'status',
      header: t('admin.registrations.col.status'),
      render: (r) =>
        r.position ? t('admin.registrations.statusPosition', { status: t(`admin.registrations.status.${r.status}`), position: r.position }) : t(`admin.registrations.status.${r.status}`),
    },
    { key: 'createdAt', header: t('admin.registrations.col.createdAt'), render: (r) => formatDateTime(r.createdAt, i18n.language) },
    {
      key: 'actions',
      header: t('admin.registrations.col.actions'),
      render: (r) => (
        <button type="button" aria-label={t('admin.registrations.remove.label', { name: label(r) })} onClick={() => setRemoving({ kind: 'one', rows: [r] })}>
          {t('admin.registrations.bulk.remove')}
        </button>
      ),
    },
  ];

  async function confirmRemove() {
    if (!removing) return;
    const { kind, rows: targets } = removing;
    setRemoving(null);
    try {
      if (kind === 'one') {
        const res = await action.run<{ promotedUserId: string | null }>('DELETE', `${base}/registrations/${targets[0].id}`);
        action.success(t(res.promotedUserId ? 'admin.registrations.done.removePromoted' : 'admin.registrations.done.remove'));
      } else {
        const res = await action.run<{ results: BulkResult[] }>('POST', `${base}/registrations/bulk-remove`, { body: { registrationIds: targets.map((r) => r.id) } });
        report(res.results);
      }
      setSelected(new Set());
    } catch (e) {
      action.fail(e);
    }
    list.reload();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const id = userId.trim();
    const msg = !id ? t('validation.required') : !UUID.test(id) ? t('validation.uuid') : undefined;
    setUserIdError(msg);
    if (msg) return;
    setBusy(true);
    try {
      const res = await action.run<{ status: 'CONFIRMED' | 'WAITLISTED'; position?: number }>('POST', `${base}/registrations`, { body: { userId: id } });
      action.success(res.status === 'WAITLISTED' ? t('admin.registrations.done.addWaitlisted', { position: res.position }) : t('admin.registrations.done.addConfirmed'));
      setUserId('');
      list.reload();
    } catch (err) {
      action.fail(err instanceof ApiError ? err : err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="registrations">
      <section>
        <h3>{t('admin.registrations.title')}</h3>
        <form noValidate className="add-user" onSubmit={add}>
          <Field name="userId" label={t('admin.registrations.add.label')} value={userId} onChange={(e) => setUserId(e.target.value)} error={userIdError} />
          <button type="submit" disabled={busy}>
            {t('admin.registrations.add.button')}
          </button>
        </form>
        <button type="button" onClick={() => void exportCsv(`${base}/registrations/export.csv`, exportQuery(params), `event-${eventId}-registrations.csv`)}>
          {t('admin.export.button')}
        </button>
        <FilterBar fields={fields} values={params.values} onApply={(v) => { setSelected(new Set()); params.setFilters(v); }} idPrefix="reg" />
        {selected.size > 0 ? (
          <BulkBar count={selected.size}>
            <button type="button" onClick={() => setRemoving({ kind: 'bulk', rows: rows.filter((r) => selected.has(r.id)) })}>
              {t('admin.registrations.bulk.remove')}
            </button>
          </BulkBar>
        ) : null}
        <DataTable
          caption={t('admin.registrations.title')}
          columns={columns}
          rows={rows}
          rowId={(r) => r.id}
          rowLabel={label}
          state={list.state}
          error={list.state === 'error' ? describeError(t, list.error) : undefined}
          onRetry={list.reload}
          selected={selected}
          onSelect={setSelected}
          paging={{
            page: params.page,
            pageSize: params.pageSize,
            total: list.state === 'ready' ? list.data.total : 0,
            onPage: (p) => { setSelected(new Set()); params.setPage(p); },
            onPageSize: (s) => { setSelected(new Set()); params.setPageSize(s); },
          }}
        />
        <ConfirmDialog
          open={removing !== null}
          title={t('admin.registrations.confirm.remove.title', { count: removing?.rows.length ?? 0 })}
          message={t('admin.registrations.confirm.remove.message', { names: nameList((removing?.rows ?? []).map(label)) })}
          confirmLabel={t('admin.registrations.confirm.remove.confirm')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemoving(null)}
        />
      </section>
      <Promotions base={base} />
    </div>
  );
}

function Promotions({ base }: { base: string }) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const list = useAdminGet<Page<PromotionRow>>(`${base}/promotions?${new URLSearchParams({ page: String(page), pageSize: String(PROMO_PAGE_SIZE) })}`);
  const columns: Column<PromotionRow>[] = [
    { key: 'name', header: t('admin.registrations.col.name'), render: (r) => r.name ?? t('admin.deletedUser') },
    { key: 'reason', header: t('admin.registrations.col.reason'), render: (r) => t(`events.promotionReason.${r.reason}`, { defaultValue: r.reason }) },
    { key: 'createdAt', header: t('admin.registrations.col.promotedAt'), render: (r) => formatDateTime(r.createdAt, i18n.language) },
  ];
  return (
    <section>
      <h3>{t('admin.registrations.promotions')}</h3>
      <DataTable
        caption={t('admin.registrations.promotions')}
        columns={columns}
        rows={list.state === 'ready' ? list.data.items : []}
        rowId={(r) => `${r.registrationId}:${r.createdAt}`}
        rowLabel={(r) => r.name ?? ''}
        state={list.state}
        error={list.state === 'error' ? describeError(t, list.error) : undefined}
        onRetry={list.reload}
        paging={{
          page,
          pageSize: PROMO_PAGE_SIZE,
          total: list.state === 'ready' ? list.data.total : 0,
          onPage: setPage,
          onPageSize: () => undefined,
        }}
      />
    </section>
  );
}
