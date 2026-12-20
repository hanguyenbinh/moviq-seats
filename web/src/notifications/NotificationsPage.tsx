import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { formErrorText } from '../auth/form';
import { formatDateTime } from '../i18n/format';
import { useNotifications, type NotificationItem } from './NotificationsProvider';

/** `/notifications` (US7): newest first; text from `messageKey` + `params` in the reader's language (FR-043). */
export function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const n = useNotifications();
  const [actionError, setActionError] = useState<ApiError | null>(null);

  const run = async (action: () => Promise<void>) => {
    setActionError(null);
    try {
      await action();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      setActionError(err);
    }
  };

  const text = (x: NotificationItem): string => {
    const params = { ...x.params };
    if (typeof params.startsAt === 'string') params.startsAt = formatDateTime(params.startsAt, i18n.language);
    return t(x.messageKey, params);
  };

  if (n.status === 'loading') return <p role="status">{t('common.loading')}</p>;
  if (n.status === 'error' && n.error) return <p role="alert">{formErrorText(t, n.error)}</p>;

  return (
    <section className="notifications-page">
      <h1>{t('common.notifications')}</h1>
      {actionError ? <p role="alert">{formErrorText(t, actionError)}</p> : null}
      {n.unread > 0 ? (
        <button type="button" onClick={() => void run(() => n.markRead())}>
          {t('notifications.markAllRead')}
        </button>
      ) : null}
      {n.items.length === 0 ? (
        <p>{t('notifications.empty')}</p>
      ) : (
        <ul>
          {n.items.map((x) => (
            <li key={x.id} className={x.readAt ? 'read' : 'unread'}>
              <p>{text(x)}</p>
              <p>{formatDateTime(x.occurredAt, i18n.language)}</p>
              {x.readAt ? null : (
                <button type="button" onClick={() => void run(() => n.markRead([x.id]))}>
                  {t('notifications.markRead')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {n.hasMore ? (
        <button type="button" onClick={() => void run(n.loadMore)}>
          {t('notifications.loadMore')}
        </button>
      ) : null}
    </section>
  );
}
