import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { dropEmpty, Field, serverFieldErrors, type FieldErrors } from '../auth/form';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatNumber } from '../i18n/format';
import { NotFoundPage } from '../pages/NotFoundPage';
import { Drawer } from './components/Drawer';
import { EventRegistrationsPage } from './EventRegistrationsPage';
import { describeError, isNotFound, useAdminAction, useAdminGet } from './useAdmin';

export interface EventDrawerProps {
  /** `null` = create an event. */
  eventId: string | null;
  onClose(): void;
  onChanged(): void;
}

interface EventDetail {
  id: string;
  title: string;
  startsAt: string;
  capacity: number;
  confirmedCount: number;
  waitlistCount: number;
  status: 'SCHEDULED' | 'CANCELLED';
  started: boolean;
  organizerName: string;
  version: number;
  detailsVersion: number;
}

interface PatchAnswer {
  promotedNames: string[];
}

/** R§12 bounds (same as the public create form): title 1–200, start in the future and ≤ 2 years, capacity 1–100,000. */
const TITLE_MAX = 200;
const CAPACITY_MAX = 100000;
const MAX_FUTURE_DAYS = 730;
const DAY_MS = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pad = (n: number) => String(n).padStart(2, '0');
/** An instant as the `datetime-local` value in the browser time zone. */
const toLocalInput = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Event detail (edit) or create panel (US11 11c): `If-Match` = detailsVersion, 412 banner, capacity error with the confirmed count. */
export function EventDrawer({ eventId, onClose, onChanged }: EventDrawerProps) {
  const { t } = useTranslation();
  return (
    <Drawer title={eventId === null ? t('admin.events.drawer.titleCreate') : t('admin.events.drawer.titleEdit')} onClose={onClose}>
      {eventId === null ? <CreateEvent onClose={onClose} onChanged={onChanged} /> : <EditEvent eventId={eventId} onChanged={onChanged} onClose={onClose} />}
    </Drawer>
  );
}

function CreateEvent({ onClose, onChanged }: Pick<EventDrawerProps, 'onClose' | 'onChanged'>) {
  const { t } = useTranslation();
  const action = useAdminAction();
  const [v, setV] = useState({ title: '', startsAt: '', capacity: '', organizerId: '' });
  const [fields, setFields] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));

  function check(): FieldErrors {
    const title = v.title.trim();
    const start = v.startsAt ? new Date(v.startsAt) : null;
    const cap = v.capacity.trim();
    const capN = Number(cap);
    const org = v.organizerId.trim();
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
      organizerId: !org ? t('validation.required') : !UUID.test(org) ? t('validation.uuid') : undefined,
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local = check();
    setFields(local);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      await action.run('POST', '/api/admin/events', {
        body: { title: v.title.trim(), startsAt: new Date(v.startsAt).toISOString(), capacity: Number(v.capacity), organizerId: v.organizerId.trim() },
      });
      action.success(t('admin.events.done.create'));
      onChanged();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'START_IN_PAST') setFields({ startsAt: t('errors.START_IN_PAST') });
      else if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else action.fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit}>
      <Field name="title" label={t('admin.events.drawer.title')} value={v.title} onChange={set('title')} error={fields.title} />
      <Field name="startsAt" type="datetime-local" label={t('admin.events.drawer.startsAt')} value={v.startsAt} onChange={set('startsAt')} error={fields.startsAt} />
      <Field
        name="capacity"
        type="number"
        inputMode="numeric"
        min={1}
        max={CAPACITY_MAX}
        label={t('admin.events.drawer.capacity')}
        value={v.capacity}
        onChange={set('capacity')}
        error={fields.capacity}
      />
      <Field name="organizerId" label={t('admin.events.drawer.organizerId')} value={v.organizerId} onChange={set('organizerId')} error={fields.organizerId} />
      <button type="submit" disabled={busy}>
        {t('admin.events.drawer.create')}
      </button>
    </form>
  );
}

function EditEvent({ eventId, onClose, onChanged }: Pick<EventDrawerProps, 'onClose' | 'onChanged'> & { eventId: string }) {
  const { t } = useTranslation();
  const detail = useAdminGet<EventDetail>(`/api/admin/events/${encodeURIComponent(eventId)}`);
  if (detail.state === 'loading') return <p role="status">{t('admin.state.loading')}</p>;
  if (detail.state === 'error') {
    if (isNotFound(detail.error)) return <NotFoundPage />;
    return (
      <div>
        <p role="alert">{describeError(t, detail.error)}</p>
        <button type="button" onClick={detail.reload}>
          {t('admin.state.retry')}
        </button>
      </div>
    );
  }
  return (
    <>
      <EventForm event={detail.data} reload={detail.reload} onChanged={onChanged} onClose={onClose} />
      <EventRegistrationsPage eventId={eventId} />
    </>
  );
}

function EventForm({ event, reload, onChanged }: Pick<EventDrawerProps, 'onClose' | 'onChanged'> & { event: EventDetail; reload(): void }) {
  const { t, i18n } = useTranslation();
  const action = useAdminAction();
  const initial = { title: event.title, startsAt: toLocalInput(event.startsAt), capacity: String(event.capacity) };
  const [v, setV] = useState(initial);
  const [fields, setFields] = useState<FieldErrors>({});
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // New server data (after a save, a reload or a 412) replaces the form. Keyed on the event's id and detailsVersion,
  // not on the object: a re-fetch of unchanged data must not wipe what the admin is typing.
  useEffect(() => {
    setV({ title: event.title, startsAt: toLocalInput(event.startsAt), capacity: String(event.capacity) });
    setFields({});
    setConflict(false);
  }, [event.id, event.detailsVersion]);

  const changes: Record<string, string | number> = {};
  if (v.title.trim() !== initial.title) changes.title = v.title.trim();
  // An empty or unparsable start never reaches `toISOString` (it throws); it is a field error on save.
  const startsAtMs = v.startsAt ? new Date(v.startsAt).getTime() : Number.NaN;
  if (v.startsAt !== initial.startsAt && !Number.isNaN(startsAtMs)) changes.startsAt = new Date(startsAtMs).toISOString();
  if (v.capacity !== initial.capacity) changes.capacity = Number(v.capacity);
  const dirty = Object.keys(changes).length > 0 || v.startsAt !== initial.startsAt;
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty) return;
    if (Number.isNaN(startsAtMs)) {
      setFields({ startsAt: v.startsAt ? t('validation.dateTime') : t('validation.required') });
      return;
    }
    setBusy(true);
    try {
      const res = await action.run<PatchAnswer>('PATCH', `/api/admin/events/${encodeURIComponent(event.id)}`, { body: changes, ifMatch: event.detailsVersion });
      action.success(res.promotedNames.length > 0 ? t('admin.events.done.promoted', { names: res.promotedNames.join(', ') }) : t('admin.saved'));
      onChanged();
      reload();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'VERSION_CONFLICT') setConflict(true);
      else if (err.code === 'CAPACITY_BELOW_CONFIRMED') setFields({ capacity: t('errors.CAPACITY_BELOW_CONFIRMED', err.params) });
      else if (err.code === 'START_IN_PAST') setFields({ startsAt: t('errors.START_IN_PAST') });
      else if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else {
        action.fail(err);
        if (['PRECONDITION_REQUIRED', 'EVENT_STARTED', 'EVENT_CANCELLED', 'NOT_FOUND'].includes(err.code)) reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelEvent() {
    setConfirming(false);
    try {
      await action.run('POST', `/api/admin/events/${encodeURIComponent(event.id)}/cancel`);
      action.success(t('admin.events.done.cancel'));
      onChanged();
    } catch (err) {
      action.fail(err);
    }
    reload();
  }

  return (
    <>
      {conflict ? (
        <div role="alert" className="banner">
          <p>{t('admin.conflict.banner')}</p>
          <button type="button" onClick={reload}>
            {t('admin.conflict.reload')}
          </button>
        </div>
      ) : null}
      <dl className="facts">
        <div>
          <dt>{t('admin.events.drawer.organizer')}</dt>
          <dd>{event.organizerName}</dd>
        </div>
        <div>
          <dt>{t('admin.events.col.status')}</dt>
          <dd>{t(`admin.events.state.${event.status}`, { defaultValue: event.status })}</dd>
        </div>
        <div>
          <dt>{t('admin.events.col.seats')}</dt>
          <dd>
            {t('admin.events.drawer.counts', {
              confirmed: formatNumber(event.confirmedCount, i18n.language),
              waitlisted: formatNumber(event.waitlistCount, i18n.language),
            })}
          </dd>
        </div>
      </dl>
      <form noValidate onSubmit={save}>
        <Field name="title" label={t('admin.events.drawer.title')} value={v.title} onChange={set('title')} error={fields.title} />
        <Field name="startsAt" type="datetime-local" label={t('admin.events.drawer.startsAt')} value={v.startsAt} onChange={set('startsAt')} error={fields.startsAt} />
        <Field
          name="capacity"
          type="number"
          inputMode="numeric"
          min={1}
          max={CAPACITY_MAX}
          label={t('admin.events.drawer.capacity')}
          value={v.capacity}
          onChange={set('capacity')}
          error={fields.capacity}
        />
        <button type="submit" disabled={!dirty || busy}>
          {t('admin.events.drawer.save')}
        </button>
      </form>
      {event.status === 'CANCELLED' ? null : (
        <button type="button" className="danger" onClick={() => setConfirming(true)}>
          {t('admin.events.drawer.cancel')}
        </button>
      )}
      <ConfirmDialog
        open={confirming}
        title={t('admin.events.confirm.cancel.title', { count: 1 })}
        message={t('admin.events.confirm.cancel.message', { names: event.title })}
        confirmLabel={t('admin.events.confirm.cancel.confirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void cancelEvent()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
