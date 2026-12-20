import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { newIdempotencyKey } from '../api/idempotency';
import { requestWithRetry } from '../api/retry';
import { useAuth } from '../auth/AuthProvider';
import { dropEmpty, Field, formErrorText, serverFieldErrors, type FieldErrors } from '../auth/form';
import { useToast } from '../components/Toast';

const TITLE_MAX = 200;
const CAPACITY_MAX = 100000;
const MAX_FUTURE_DAYS = 730;
const DAY_MS = 24 * 3600 * 1000;

interface Values {
  title: string;
  startsAt: string;
  capacity: string;
}

/** `/events/new` (US2, FR-005): R§12 bounds checked before sending; the server re-checks them. */
export function CreateEventPage() {
  const { t } = useTranslation();
  const { api } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [v, setV] = useState<Values>({ title: '', startsAt: '', capacity: '' });
  const [fields, setFields] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // One Idempotency-Key per intent (R§5): a re-submit of the same values reuses it; editing a value starts a new one.
  const key = useRef<{ for: string; key: string } | null>(null);

  const set = (name: keyof Values) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [name]: e.target.value }));

  function check(): FieldErrors {
    const title = v.title.trim();
    const start = v.startsAt ? new Date(v.startsAt) : null;
    const cap = v.capacity.trim();
    const capN = Number(cap);
    const now = Date.now();
    return dropEmpty({
      title: !title ? t('validation.required') : title.length > TITLE_MAX ? t('validation.maxLength', { max: TITLE_MAX }) : undefined,
      startsAt: !start
        ? t('validation.required')
        : Number.isNaN(start.getTime())
          ? t('validation.dateTime')
          : start.getTime() <= now
            ? t('errors.START_IN_PAST')
            : start.getTime() > now + MAX_FUTURE_DAYS * DAY_MS
              ? t('validation.maxFuture', { days: MAX_FUTURE_DAYS })
              : undefined,
      capacity: !cap
        ? t('validation.required')
        : !Number.isInteger(capN)
          ? t('validation.integer')
          : capN < 1
            ? t('validation.min', { min: 1 })
            : capN > CAPACITY_MAX
              ? t('validation.max', { max: CAPACITY_MAX })
              : undefined,
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local = check();
    setFields(local);
    setFormError(undefined);
    if (Object.keys(local).length) return;
    const body = { title: v.title.trim(), startsAt: new Date(v.startsAt).toISOString(), capacity: Number(v.capacity) };
    const intent = JSON.stringify(body);
    setBusy(true);
    try {
      if (key.current?.for !== intent) key.current = { for: intent, key: newIdempotencyKey() };
      const created = await requestWithRetry<{ id: string }>(api, 'POST', '/api/events', { body, idempotencyKey: key.current.key });
      navigate(`/events/${created.id}`);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'START_IN_PAST') setFields({ startsAt: t('errors.START_IN_PAST') });
      else if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else if (err.code === 'UNKNOWN_OUTCOME') toast.show({ kind: 'error', message: t('events.create.unknownOutcome') });
      else setFormError(formErrorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="create-event-page">
      <h1>{t('events.create.heading')}</h1>
      <form noValidate onSubmit={submit}>
        {formError ? <p role="alert">{formError}</p> : null}
        <Field name="title" label={t('events.create.title')} value={v.title} onChange={set('title')} error={fields.title} />
        <Field
          name="startsAt"
          type="datetime-local"
          label={t('events.create.startsAt')}
          value={v.startsAt}
          onChange={set('startsAt')}
          error={fields.startsAt}
        />
        <Field
          name="capacity"
          type="number"
          inputMode="numeric"
          min={1}
          max={CAPACITY_MAX}
          label={t('events.create.capacity')}
          value={v.capacity}
          onChange={set('capacity')}
          error={fields.capacity}
        />
        <button type="submit" disabled={busy}>
          {t('events.create.submit')}
        </button>
      </form>
    </section>
  );
}
