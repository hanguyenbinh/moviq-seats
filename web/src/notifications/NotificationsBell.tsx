import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useNotifications } from './NotificationsProvider';

/** Header bell (T040 slot): link to `/notifications` with the unread count; no badge while loading, failed or zero. */
export function NotificationsBell() {
  const { t } = useTranslation();
  const { unread } = useNotifications();
  return (
    <Link to="/notifications" aria-label={t('notifications.bell', { count: unread })}>
      <span aria-hidden="true">🔔</span>
      {unread > 0 ? (
        <span className="badge" aria-hidden="true">
          {unread}
        </span>
      ) : null}
    </Link>
  );
}
