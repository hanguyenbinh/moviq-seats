import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useEventList } from '../api/queries';
import { formErrorText } from '../auth/form';
import { formatDateTime } from '../i18n/format';

/** `/` (US3): upcoming events with seats left. */
export function EventListPage() {
  const { t, i18n } = useTranslation();
  const list = useEventList();

  if (list.state === 'loading') return <p role="status">{t('common.loading')}</p>;
  if (list.state === 'error') return <p role="alert">{formErrorText(t, list.error)}</p>;
  if (list.state !== 'ready') return null;

  return (
    <section className="event-list-page">
      <h1>{t('events.list.title')}</h1>
      {list.items.length === 0 ? (
        <p>{t('events.list.empty')}</p>
      ) : (
        <ul>
          {list.items.map((e) => (
            <li key={e.id}>
              <Link to={`/events/${e.id}`}>{e.title}</Link>
              <p>{formatDateTime(e.startsAt, i18n.language)}</p>
              <p>{t('events.page.organizer', { name: e.organizerName })}</p>
              <p>{t('events.page.seatsLeft', { count: e.seatsLeft })}</p>
            </li>
          ))}
        </ul>
      )}
      {list.moreError ? <p role="alert">{formErrorText(t, list.moreError)}</p> : null}
      {list.hasMore ? (
        <button type="button" disabled={list.moreBusy} onClick={list.loadMore}>
          {t('events.list.loadMore')}
        </button>
      ) : null}
    </section>
  );
}
