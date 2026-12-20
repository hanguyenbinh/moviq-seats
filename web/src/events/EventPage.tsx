import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useEventPage } from '../api/queries';
import { useOptionalAuth } from '../auth/AuthProvider';
import { formErrorText } from '../auth/form';
import { formatDateTime } from '../i18n/format';
import { NotFoundPage } from '../pages/NotFoundPage';
import { CancelButton } from './CancelButton';
import { SignUpButton } from './SignUpButton';

/** `/events/:id` (US3, US4): public details, seats left, attendees, waitlist, my status and the sign-up form when signed in. */
export function EventPage() {
  const { t, i18n } = useTranslation();
  const { id = '' } = useParams();
  const load = useEventPage(id);
  const auth = useOptionalAuth();
  const loc = useLocation();

  if (load.state === 'loading') return <p role="status">{t('common.loading')}</p>;
  if (load.state === 'notFound') return <NotFoundPage />;
  if (load.state === 'error') return <p role="alert">{formErrorText(t, load.error)}</p>;

  const { event, mine, attendees, waitlist } = load;
  const me = auth?.user ?? null;
  // The public event carries no organizer id (contracts/api.md): the name match only decides whether the link is shown; the server still answers 403 to anyone else.
  const canManage = me !== null && (me.role === 'ADMIN' || me.name === event.organizerName);
  // US4: the form shows only when I can sign up (signed in, no active spot, scheduled and not started).
  const canSignUp = mine !== null && mine.status === null && event.status === 'SCHEDULED' && !event.started;
  const canCancel = mine !== null && mine.status !== null && event.status === 'SCHEDULED' && !event.started;
  const moreControls = (list: 'attendees' | 'waitlist', cursor: string | null) => (
    <>
      {load.moreError[list] ? <p role="alert">{formErrorText(t, load.moreError[list]!)}</p> : null}
      {cursor ? (
        <button type="button" disabled={load.moreBusy[list]} onClick={() => load.loadMore(list)}>
          {t(`events.page.loadMore.${list}`)}
        </button>
      ) : null}
    </>
  );
  return (
    <article className="event-page">
      <h1>{event.title}</h1>
      <p>{formatDateTime(event.startsAt, i18n.language)}</p>
      <p>{t('events.page.organizer', { name: event.organizerName })}</p>
      {event.status === 'CANCELLED' ? (
        <p className="badge">{t('events.page.cancelled')}</p>
      ) : event.started ? (
        <p className="badge">{t('events.page.started')}</p>
      ) : null}
      <p>{t('events.page.seatsLeft', { count: event.seatsLeft })}</p>
      {mine?.status === 'CONFIRMED' ? <p>{t('events.page.myConfirmed')}</p> : null}
      {mine?.status === 'WAITLISTED' ? <p>{t('events.page.myWaitlisted', { position: mine.position })}</p> : null}
      {canSignUp ? <SignUpButton eventId={event.id} onChanged={load.refresh} /> : null}
      {me === null && event.status === 'SCHEDULED' && !event.started ? (
        <p>
          <Link to={`/login?returnTo=${encodeURIComponent(loc.pathname)}`}>{t('events.page.signInToRegister')}</Link>
        </p>
      ) : null}
      {canManage ? (
        <p>
          <Link to={`/events/${encodeURIComponent(event.id)}/manage`}>{t('events.manage.title')}</Link>
        </p>
      ) : null}
      {canCancel ? <CancelButton eventId={event.id} eventTitle={event.title} onChanged={load.refresh} /> : null}

      <h2>{t('events.page.attendees')}</h2>
      {attendees.items.length ? (
        <ul>
          {attendees.items.map((a, i) => (
            <li key={`${i}-${a.name ?? ''}`}>{a.name ?? t('admin.deletedUser')}</li>
          ))}
        </ul>
      ) : (
        <p>{t('events.page.noAttendees')}</p>
      )}
      {moreControls('attendees', attendees.nextCursor)}

      <h2>{t('events.page.waitlist')}</h2>
      {waitlist.items.length ? (
        <ol>
          {waitlist.items.map((w) => (
            <li key={w.position} value={w.position}>
              {w.name ?? t('admin.deletedUser')}
            </li>
          ))}
        </ol>
      ) : (
        <p>{t('events.page.noWaitlist')}</p>
      )}
      {moreControls('waitlist', waitlist.nextCursor)}
    </article>
  );
}
