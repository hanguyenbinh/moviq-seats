import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { newIdempotencyKey } from '../api/idempotency';
import { requestWithRetry } from '../api/retry';
import { useAuth } from '../auth/AuthProvider';
import { formErrorText } from '../auth/form';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';

interface CancelAnswer {
  cancelled: true;
  promotedName: string | null;
  version: number;
}

/**
 * Cancel my spot (US5): a confirm dialog that names the event, then DELETE with one Idempotency-Key per intent (R§5),
 * kept until a definite answer so the retry of an unknown outcome reuses it. The toast names the person promoted, if
 * any; the page then refetches, with `minVersion` when the server returned one (R§9 read-your-writes).
 */
export function CancelButton({ eventId, eventTitle, onChanged }: { eventId: string; eventTitle: string; onChanged: (minVersion?: number) => void }) {
  const { t } = useTranslation();
  const { api, user } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  if (!user) return null;

  async function confirm() {
    setOpen(false);
    setBusy(true);
    try {
      key.current ??= newIdempotencyKey();
      const res = await requestWithRetry<CancelAnswer>(api, 'DELETE', `/api/events/${encodeURIComponent(eventId)}/registrations/me`, { idempotencyKey: key.current });
      key.current = null;
      const message = res.promotedName ? t('events.cancel.donePromoted', { name: res.promotedName }) : t('events.cancel.done');
      toast.show({ kind: 'success', message });
      onChanged(res.version);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code !== 'UNKNOWN_OUTCOME') key.current = null;
      toast.show({ kind: 'error', message: formErrorText(t, err) });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="danger" disabled={busy} onClick={() => setOpen(true)}>
        {t('events.cancel.open')}
      </button>
      <ConfirmDialog
        open={open}
        title={t('events.cancel.title')}
        message={t('events.cancel.message', { title: eventTitle })}
        confirmLabel={t('events.cancel.confirm')}
        cancelLabel={t('events.cancel.keep')}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
