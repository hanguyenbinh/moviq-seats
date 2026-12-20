import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { newIdempotencyKey } from '../api/idempotency';
import { requestWithRetry } from '../api/retry';
import { useAuth } from '../auth/AuthProvider';
import { Field, formErrorText } from '../auth/form';
import { useToast } from '../components/Toast';

interface SignUpAnswer {
  status: 'CONFIRMED' | 'WAITLISTED';
  position?: number;
  version: number;
  alreadySignedUp?: true;
}

/**
 * Sign-up form on the event page (US4): my name and email come from my account, read-only. One Idempotency-Key per
 * intent (R§5), kept until a definite answer so a retry of an unknown outcome reuses it. After any answer the page
 * refetches, with `minVersion` when the server returned one (R§9 read-your-writes).
 */
export function SignUpButton({ eventId, onChanged }: { eventId: string; onChanged: (minVersion?: number) => void }) {
  const { t } = useTranslation();
  const { api, user } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  if (!user) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    // A second click cannot submit: the button is disabled while a request runs.
    setBusy(true);
    try {
      key.current ??= newIdempotencyKey();
      const res = await requestWithRetry<SignUpAnswer>(api, 'POST', `/api/events/${encodeURIComponent(eventId)}/registrations`, { idempotencyKey: key.current });
      key.current = null;
      const message = res.alreadySignedUp
        ? t('errors.ALREADY_SIGNED_UP')
        : res.status === 'CONFIRMED'
          ? t('events.signUp.confirmed')
          : t('events.signUp.waitlisted', { position: res.position });
      toast.show({ kind: res.alreadySignedUp ? 'info' : 'success', message });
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
    <form className="sign-up" onSubmit={submit}>
      <h2>{t('events.signUp.heading')}</h2>
      <Field name="signUpName" label={t('events.signUp.name')} value={user.name} readOnly />
      <Field name="signUpEmail" label={t('events.signUp.email')} value={user.email} readOnly />
      <button type="submit" disabled={busy}>
        {t('events.signUp.submit')}
      </button>
    </form>
  );
}
