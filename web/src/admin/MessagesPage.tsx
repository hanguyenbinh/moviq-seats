import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../i18n/format';
import { DataTable, type Column } from './components/DataTable';
import { FilterBar, type FilterField } from './components/FilterBar';
import { filterQuery, useListParams } from './params';
import { describeError, useAdminAction, useCursorList } from './useAdmin';

interface Delivery {
  outboxId: string;
  consumer: string;
  type: string;
  aggregateId: string;
  occurredAt: string;
  attempts: number;
  lastError: string | null;
  availableAt: string;
  deliveredAt: string | null;
  deadAt: string | null;
}

type DeliveryStatus = 'pending' | 'delivered' | 'dead';
const STATUSES: DeliveryStatus[] = ['pending', 'delivered', 'dead'];
const FILTERS = ['status', 'consumer', 'type', 'from', 'to'] as const;
const LIMIT = '50';

const deliveryId = (d: Delivery): string => `${d.outboxId}:${d.consumer}`;

const statusOf = (d: Delivery): DeliveryStatus => (d.deadAt ? 'dead' : d.deliveredAt ? 'delivered' : 'pending');

/** `/admin/messages` (US11 11e, FR-033): background messages (outbox deliveries), filters in the URL, retry a failed one. */
export function MessagesPage() {
  const { t, i18n } = useTranslation();
  const params = useListParams({ filters: FILTERS });
  const query = useMemo(() => {
    const q = filterQuery(params.values);
    q.set('limit', LIMIT);
    return q.toString();
  }, [params.values]);
  const list = useCursorList<Delivery>('/api/admin/outbox', query, deliveryId);
  const action = useAdminAction();

  const fields = useMemo<FilterField[]>(
    () => [
      { name: 'status', label: t('admin.messages.filters.status'), type: 'select', options: STATUSES.map((s) => ({ value: s, label: t(`admin.messages.status.${s}`) })) },
      { name: 'consumer', label: t('admin.messages.filters.consumer'), type: 'text' },
      { name: 'type', label: t('admin.messages.filters.type'), type: 'text' },
      { name: 'from', label: t('admin.messages.filters.from'), type: 'date' },
      { name: 'to', label: t('admin.messages.filters.to'), type: 'date' },
    ],
    [t],
  );

  async function retry(d: Delivery) {
    try {
      await action.run('POST', `/api/admin/outbox/${encodeURIComponent(d.outboxId)}/${encodeURIComponent(d.consumer)}/retry`);
      action.success(t('admin.messages.retried'));
    } catch (e) {
      action.fail(e);
    }
    list.reload();
  }

  const columns: Column<Delivery>[] = [
    { key: 'type', header: t('admin.messages.col.type'), render: (d) => d.type },
    { key: 'consumer', header: t('admin.messages.col.consumer'), render: (d) => d.consumer },
    { key: 'aggregateId', header: t('admin.messages.col.aggregateId'), render: (d) => d.aggregateId },
    { key: 'occurredAt', header: t('admin.messages.col.occurredAt'), render: (d) => formatDateTime(d.occurredAt, i18n.language) },
    { key: 'attempts', header: t('admin.messages.col.attempts'), render: (d) => d.attempts },
    { key: 'lastError', header: t('admin.messages.col.lastError'), render: (d) => d.lastError ?? '' },
    { key: 'status', header: t('admin.messages.col.status'), render: (d) => t(`admin.messages.status.${statusOf(d)}`) },
    {
      key: 'actions',
      header: t('admin.messages.col.actions'),
      render: (d) =>
        statusOf(d) === 'dead' ? (
          <button type="button" onClick={() => void retry(d)}>
            {t('admin.messages.retry')}
          </button>
        ) : null,
    },
  ];

  return (
    <section className="admin-page">
      <h1>{t('admin.messages.title')}</h1>
      <FilterBar fields={fields} values={params.values} onApply={params.setFilters} />
      <DataTable
        caption={t('admin.messages.title')}
        columns={columns}
        rows={list.items}
        rowId={(d) => `${d.outboxId}:${d.consumer}`}
        rowLabel={(d) => d.type}
        state={list.state}
        error={list.error ? describeError(t, list.error) : undefined}
        onRetry={list.reload}
        hasMore={list.hasMore}
        onLoadMore={() => void list.loadMore()}
      />
    </section>
  );
}
