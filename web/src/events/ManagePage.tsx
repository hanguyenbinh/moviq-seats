import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { formErrorText } from '../auth/form';
import { useToast } from '../components/Toast';
import { formatDateTime } from '../i18n/format';
import { ForbiddenPage } from '../pages/ForbiddenPage';
import { NotFoundPage } from '../pages/NotFoundPage';

export type ManageList = 'attendees' | 'waitlist' | 'promotions';
const LISTS: ManageList[] = ['attendees', 'waitlist', 'promotions'];

/** One row of `GET /events/:id/manage` (contracts/api.md): a deleted user is `name: null, deleted: true`. */
export interface ManageRow {
  name: string | null;
  email?: string | null;
  deleted?: boolean;
  position?: number;
  reason?: string;
  createdAt?: string;
}

interface ManagePageData {
  items: ManageRow[];
  nextCursor: string | null;
}

type State =
  | { state: 'loading' }
  | { state: 'forbidden' }
  | { state: 'notFound' }
  | { state: 'error'; error: ApiError }
  | { state: 'ready'; items: ManageRow[]; nextCursor: string | null };

const isForbidden = (e: ApiError): boolean => e.code === 'NOT_EVENT_OWNER' || e.code === 'FORBIDDEN';
const isNotFound = (e: ApiError): boolean =>
  e.code === 'NOT_FOUND' || (e.code === 'VALIDATION_FAILED' && e.fields.some((f) => f.field === 'id'));

/** First page of a tab, then "load more" by cursor; switching the tab or the event starts over. */
function useManageList(id: string, list: ManageList) {
  const { api } = useAuth();
  const { t } = useTranslation();
  const toast = useToast();
  const [load, setLoad] = useState<State>({ state: 'loading' });
  const [more, setMore] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoad({ state: 'loading' });
    api
      .request<ManagePageData>('GET', `/api/events/${encodeURIComponent(id)}/manage?list=${list}`)
      .then((page) => alive && setLoad({ state: 'ready', items: page.items, nextCursor: page.nextCursor }))
      .catch((err: unknown) => {
        if (!alive) return;
        if (!(err instanceof ApiError)) throw err;
        setLoad(isForbidden(err) ? { state: 'forbidden' } : isNotFound(err) ? { state: 'notFound' } : { state: 'error', error: err });
      });
    return () => {
      alive = false;
    };
  }, [api, id, list]);

  const loadMore = useCallback(async () => {
    if (load.state !== 'ready' || !load.nextCursor) return;
    setMore(true);
    try {
      const page = await api.request<ManagePageData>('GET', `/api/events/${encodeURIComponent(id)}/manage?list=${list}&cursor=${encodeURIComponent(load.nextCursor)}`);
      setLoad({ state: 'ready', items: [...load.items, ...page.items], nextCursor: page.nextCursor });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.show({ kind: 'error', message: formErrorText(t, err) });
    } finally {
      setMore(false);
    }
  }, [api, id, list, load, t, toast]);

  return { load, loadMore, more };
}

/** `/events/:id/manage` (US6, FR-019): the organizer's lists with emails; 403 shows the Forbidden page. */
export function ManagePage() {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const [list, setList] = useState<ManageList>('attendees');
  const { load, loadMore, more } = useManageList(id, list);

  if (load.state === 'forbidden') return <ForbiddenPage />;
  if (load.state === 'notFound') return <NotFoundPage />;

  const nameOf = (r: ManageRow) => r.name ?? t('admin.deletedUser');
  return (
    <section className="manage-page">
      <h1>{t('events.manage.title')}</h1>
      <div role="tablist">
        {LISTS.map((l) => (
          <button key={l} type="button" role="tab" aria-selected={l === list} onClick={() => setList(l)}>
            {t(`events.manage.tabs.${l}`)}
          </button>
        ))}
      </div>
      {load.state === 'loading' ? <p role="status">{t('common.loading')}</p> : null}
      {load.state === 'error' ? <p role="alert">{formErrorText(t, load.error)}</p> : null}
      {load.state === 'ready' && load.items.length === 0 ? <p>{t('events.manage.empty')}</p> : null}
      {load.state === 'ready' && load.items.length > 0 ? (
        <table>
          <thead>
            <tr>
              {list === 'waitlist' ? <th>{t('events.manage.col.position')}</th> : null}
              <th>{t('events.manage.col.name')}</th>
              <th>{t('events.manage.col.email')}</th>
              {list === 'promotions' ? <th>{t('events.manage.col.reason')}</th> : null}
              {list === 'promotions' ? <th>{t('events.manage.col.promotedAt')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {load.items.map((r, i) => (
              <tr key={i}>
                {list === 'waitlist' ? <td>{r.position}</td> : null}
                <td>{nameOf(r)}</td>
                <td>{r.email ?? '—'}</td>
                {list === 'promotions' ? <td>{r.reason ? t(`events.promotionReason.${r.reason}`, { defaultValue: r.reason }) : '—'}</td> : null}
                {list === 'promotions' ? <td>{r.createdAt ? formatDateTime(r.createdAt, i18n.language) : '—'}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {load.state === 'ready' && load.nextCursor ? (
        <button type="button" disabled={more} onClick={() => void loadMore()}>
          {t('events.manage.loadMore')}
        </button>
      ) : null}
    </section>
  );
}
