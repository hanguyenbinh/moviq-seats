import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatNumber } from '../i18n/format';
import { describeError, useAdminGet } from './useAdmin';

interface Dashboard {
  users: { total: number; active: number; disabled: number };
  events: { upcoming: number; past: number; cancelled: number; full: number; withWaitlist: number };
  registrations: { confirmed: number; waitlisted: number };
  signupsToday: number;
  closestToFull: { id: string; title: string; fillRate: number }[];
  outboxPending: number;
  outboxDead: number;
}

function Stat({ label, value }: { label: string; value: number }) {
  const { i18n } = useTranslation();
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{formatNumber(value, i18n.language)}</dd>
    </div>
  );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="stat-group">
      <h2>{heading}</h2>
      <dl>{children}</dl>
    </section>
  );
}

/** `/admin` (US11 11a, FR-029): totals, events closest to full, background message counts; "today" in the browser time zone. */
export function DashboardPage() {
  const { t } = useTranslation();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const res = useAdminGet<Dashboard>(`/api/admin/dashboard?${new URLSearchParams({ tz })}`);

  return (
    <section className="admin-page">
      <h1>{t('admin.dashboard.title')}</h1>
      {res.state === 'loading' ? <p role="status">{t('admin.state.loading')}</p> : null}
      {res.state === 'error' ? (
        <div>
          <p role="alert">{describeError(t, res.error)}</p>
          <button type="button" onClick={res.reload}>
            {t('admin.state.retry')}
          </button>
        </div>
      ) : null}
      {res.state === 'ready' ? (
        <>
          <div className="stat-groups">
            <Group heading={t('admin.dashboard.usersHeading')}>
              <Stat label={t('admin.dashboard.totalUsers')} value={res.data.users.total} />
              <Stat label={t('admin.dashboard.activeUsers')} value={res.data.users.active} />
              <Stat label={t('admin.dashboard.disabledUsers')} value={res.data.users.disabled} />
            </Group>
            <Group heading={t('admin.dashboard.eventsHeading')}>
              <Stat label={t('admin.dashboard.upcomingEvents')} value={res.data.events.upcoming} />
              <Stat label={t('admin.dashboard.pastEvents')} value={res.data.events.past} />
              <Stat label={t('admin.dashboard.cancelledEvents')} value={res.data.events.cancelled} />
              <Stat label={t('admin.dashboard.fullEvents')} value={res.data.events.full} />
              <Stat label={t('admin.dashboard.waitlistEvents')} value={res.data.events.withWaitlist} />
            </Group>
            <Group heading={t('admin.dashboard.registrationsHeading')}>
              <Stat label={t('admin.dashboard.confirmedSpots')} value={res.data.registrations.confirmed} />
              <Stat label={t('admin.dashboard.waitlistedSpots')} value={res.data.registrations.waitlisted} />
              <Stat label={t('admin.dashboard.signupsToday')} value={res.data.signupsToday} />
            </Group>
            <Group heading={t('admin.dashboard.messagesHeading')}>
              <Stat label={t('admin.dashboard.pending')} value={res.data.outboxPending} />
              <Stat label={t('admin.dashboard.failed')} value={res.data.outboxDead} />
            </Group>
          </div>
          <p>
            <Link to="/admin/messages">{t('admin.dashboard.viewMessages')}</Link>
          </p>
          <section>
            <h2>{t('admin.dashboard.closestToFull')}</h2>
            {res.data.closestToFull.length === 0 ? (
              <p>{t('admin.state.empty')}</p>
            ) : (
              <ul aria-label={t('admin.dashboard.closestToFull')}>
                {res.data.closestToFull.map((e) => (
                  <li key={e.id}>
                    <Link to={`/admin/events/${e.id}`}>{e.title}</Link> <span>{t('admin.dashboard.fillRate', { rate: e.fillRate })}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
