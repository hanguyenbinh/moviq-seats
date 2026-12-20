import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import { dropEmpty, Field, passwordError, serverFieldErrors, type FieldErrors } from '../auth/form';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatDateTime } from '../i18n/format';
import { NotFoundPage } from '../pages/NotFoundPage';
import { DataTable, type Column } from './components/DataTable';
import { Drawer } from './components/Drawer';
import { SelectField } from './components/Fields';
import { describeError, isNotFound, useAdminAction, useAdminGet, type Page } from './useAdmin';

export interface UserDrawerProps {
  /** `null` = create a user. */
  userId: string | null;
  onClose(): void;
  /** A write succeeded: the list behind the drawer reloads. */
  onChanged(): void;
}

interface UserDetail {
  id: string;
  name: string | null;
  email: string;
  role: 'USER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED' | 'DELETED';
  deleted?: boolean;
  detailsVersion: number;
}

interface UserRegistration {
  id: string;
  eventId: string;
  eventTitle: string;
  status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';
  position?: number;
  createdAt: string;
}

type Confirm = 'disable' | 'enable' | 'delete' | 'reset';

const REG_PAGE_SIZE = 20;

/** User detail (edit) or create panel (US11 11b): `If-Match` = detailsVersion, 412 banner, confirm dialogs naming the user. */
export function UserDrawer({ userId, onClose, onChanged }: UserDrawerProps) {
  const { t } = useTranslation();
  return (
    <Drawer title={userId === null ? t('admin.users.drawer.titleCreate') : t('admin.users.drawer.titleEdit')} onClose={onClose}>
      {userId === null ? <CreateUser onClose={onClose} onChanged={onChanged} /> : <EditUser userId={userId} onClose={onClose} onChanged={onChanged} />}
    </Drawer>
  );
}

function RoleSelect({ value, onChange, disabled }: { value: string; onChange(v: string): void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <SelectField
      name="role"
      label={t('admin.users.drawer.role')}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      options={(['USER', 'ADMIN'] as const).map((r) => ({ value: r, label: t(`admin.users.role.${r}`) }))}
    />
  );
}

function CreateUser({ onClose, onChanged }: Pick<UserDrawerProps, 'onClose' | 'onChanged'>) {
  const { t } = useTranslation();
  const action = useAdminAction();
  const [v, setV] = useState({ name: '', email: '', role: 'USER', temporaryPassword: '' });
  const [fields, setFields] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local = dropEmpty({
      name: v.name.trim() ? undefined : t('validation.required'),
      email: v.email.trim() ? undefined : t('validation.required'),
      temporaryPassword: passwordError(t, v.temporaryPassword),
    });
    setFields(local);
    if (Object.keys(local).length) return;
    setBusy(true);
    try {
      await action.run('POST', '/api/admin/users', { body: { name: v.name.trim(), email: v.email.trim(), role: v.role, temporaryPassword: v.temporaryPassword } });
      action.success(t('admin.users.done.create'));
      onChanged();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') setFields({ email: t('errors.EMAIL_TAKEN') });
      else if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else action.fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit}>
      <Field name="name" label={t('admin.users.drawer.name')} value={v.name} onChange={set('name')} error={fields.name} />
      <Field name="email" type="email" label={t('admin.users.drawer.email')} value={v.email} onChange={set('email')} error={fields.email} />
      <RoleSelect value={v.role} onChange={(role) => setV((o) => ({ ...o, role }))} />
      <Field
        name="temporaryPassword"
        type="password"
        autoComplete="new-password"
        label={t('admin.users.drawer.temporaryPassword')}
        value={v.temporaryPassword}
        onChange={set('temporaryPassword')}
        error={fields.temporaryPassword}
      />
      <button type="submit" disabled={busy}>
        {t('admin.users.drawer.create')}
      </button>
    </form>
  );
}

function EditUser({ userId, onClose, onChanged }: Pick<UserDrawerProps, 'onClose' | 'onChanged'> & { userId: string }) {
  const { t } = useTranslation();
  const detail = useAdminGet<UserDetail>(`/api/admin/users/${encodeURIComponent(userId)}`);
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
  return <UserForm user={detail.data} reload={detail.reload} onClose={onClose} onChanged={onChanged} />;
}

function UserForm({ user, reload, onClose, onChanged }: Pick<UserDrawerProps, 'onClose' | 'onChanged'> & { user: UserDetail; reload(): void }) {
  const { t } = useTranslation();
  const action = useAdminAction();
  const initial = { name: user.name ?? '', email: user.email, role: user.role as string };
  const [v, setV] = useState(initial);
  const [fields, setFields] = useState<FieldErrors>({});
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [password, setPassword] = useState('');
  const [passwordMsg, setPasswordMsg] = useState<string>();

  // New server data (after a save, a reload or a 412) replaces the form. Keyed on id, detailsVersion and status, not
  // on the object: a re-fetch of unchanged data must not wipe what the admin is typing.
  useEffect(() => {
    setV({ name: user.name ?? '', email: user.email, role: user.role });
    setFields({});
    setConflict(false);
  }, [user.id, user.detailsVersion, user.status]);

  const deleted = user.status === 'DELETED';
  const displayName = user.name ?? t('admin.deletedUser');
  const changes: Record<string, string> = {};
  if (v.name.trim() !== initial.name) changes.name = v.name.trim();
  if (v.email.trim() !== initial.email) changes.email = v.email.trim();
  if (v.role !== initial.role) changes.role = v.role;
  const dirty = Object.keys(changes).length > 0;
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty) return;
    setBusy(true);
    try {
      await action.run('PATCH', `/api/admin/users/${encodeURIComponent(user.id)}`, { body: changes, ifMatch: user.detailsVersion });
      action.success(t('admin.saved'));
      onChanged();
      reload();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'VERSION_CONFLICT') setConflict(true);
      else if (err.code === 'PRECONDITION_REQUIRED') {
        action.fail(err);
        reload();
      } else if (err.code === 'EMAIL_TAKEN') setFields({ email: t('errors.EMAIL_TAKEN') });
      else if (err.code === 'VALIDATION_FAILED') setFields(serverFieldErrors(t, err));
      else {
        action.fail(err);
        if (err.code === 'NOT_FOUND') reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function runConfirmed() {
    const what = confirm;
    setConfirm(null);
    if (!what) return;
    try {
      if (what === 'delete') {
        await action.run('DELETE', `/api/admin/users/${encodeURIComponent(user.id)}`);
      } else if (what === 'reset') {
        await action.run('POST', `/api/admin/users/${encodeURIComponent(user.id)}/reset-password`, { body: { temporaryPassword: password } });
        setPassword('');
      } else {
        await action.run('POST', `/api/admin/users/${encodeURIComponent(user.id)}/${what}`);
      }
      action.success(t(`admin.users.done.${what}`));
      onChanged();
      if (what === 'delete') onClose();
      else reload();
    } catch (err) {
      action.fail(err);
      if (err instanceof ApiError && err.code === 'NOT_FOUND') reload();
    }
  }

  function askReset() {
    const msg = passwordError(t, password);
    setPasswordMsg(msg);
    if (!msg) setConfirm('reset');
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
      {deleted ? <p>{t('admin.users.drawer.deletedNote')}</p> : null}
      <form noValidate onSubmit={save}>
        <Field name="name" label={t('admin.users.drawer.name')} value={v.name} onChange={set('name')} error={fields.name} disabled={deleted} />
        <Field name="email" type="email" label={t('admin.users.drawer.email')} value={v.email} onChange={set('email')} error={fields.email} disabled={deleted} />
        <RoleSelect value={v.role} onChange={(role) => setV((o) => ({ ...o, role }))} disabled={deleted} />
        <p>{t(`admin.users.status.${user.status}`)}</p>
        {deleted ? null : (
          <button type="submit" disabled={!dirty || busy}>
            {t('admin.users.drawer.save')}
          </button>
        )}
      </form>
      {deleted ? null : (
        <>
          <div className="drawer-actions">
            {user.status === 'DISABLED' ? (
              <button type="button" onClick={() => setConfirm('enable')}>
                {t('admin.users.drawer.enable')}
              </button>
            ) : (
              <button type="button" onClick={() => setConfirm('disable')}>
                {t('admin.users.drawer.disable')}
              </button>
            )}
            <button type="button" className="danger" onClick={() => setConfirm('delete')}>
              {t('admin.users.drawer.delete')}
            </button>
          </div>
          <div className="drawer-section">
            <Field
              name="resetPassword"
              type="password"
              autoComplete="new-password"
              label={t('admin.users.drawer.temporaryPassword')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={passwordMsg}
            />
            <button type="button" onClick={askReset}>
              {t('admin.users.drawer.reset')}
            </button>
          </div>
        </>
      )}
      <UserRegistrations userId={user.id} />
      <ConfirmDialog
        open={confirm !== null}
        title={confirm ? t(`admin.users.confirm.${confirm}.title`, { count: 1, name: displayName }) : ''}
        message={confirm ? t(`admin.users.confirm.${confirm}.message`, { names: displayName, name: displayName }) : ''}
        confirmLabel={confirm ? t(`admin.users.confirm.${confirm}.confirm`) : ''}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void runConfirmed()}
        onCancel={() => setConfirm(null)}
      />
    </>
  );
}

function UserRegistrations({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const q = new URLSearchParams();
  if (status) q.set('status', status);
  q.set('page', String(page));
  q.set('pageSize', String(REG_PAGE_SIZE));
  const list = useAdminGet<Page<UserRegistration>>(`/api/admin/users/${encodeURIComponent(userId)}/registrations?${q}`);

  const columns: Column<UserRegistration>[] = [
    { key: 'event', header: t('admin.users.drawer.colEvent'), render: (r) => <Link to={`/admin/events/${r.eventId}`}>{r.eventTitle}</Link> },
    {
      key: 'status',
      header: t('admin.users.drawer.colStatus'),
      render: (r) =>
        r.position ? t('admin.registrations.statusPosition', { status: t(`admin.registrations.status.${r.status}`), position: r.position }) : t(`admin.registrations.status.${r.status}`),
    },
    { key: 'createdAt', header: t('admin.users.drawer.colCreated'), render: (r) => formatDateTime(r.createdAt, i18n.language) },
  ];

  return (
    <section className="drawer-section">
      <h3>{t('admin.users.drawer.registrations')}</h3>
      <SelectField
        name="regStatus"
        label={t('admin.registrations.filters.status')}
        value={status}
        onChange={(e) => {
          setStatus(e.target.value);
          setPage(1);
        }}
        options={[
          { value: '', label: t('admin.filters.any') },
          ...(['CONFIRMED', 'WAITLISTED', 'CANCELLED'] as const).map((s) => ({ value: s, label: t(`admin.registrations.status.${s}`) })),
        ]}
      />
      <DataTable
        caption={t('admin.users.drawer.registrations')}
        columns={columns}
        rows={list.state === 'ready' ? list.data.items : []}
        rowId={(r) => r.id}
        rowLabel={(r) => r.eventTitle}
        state={list.state}
        error={list.state === 'error' ? describeError(t, list.error) : undefined}
        onRetry={list.reload}
        emptyText={t('admin.users.drawer.noRegistrations')}
        paging={{
          page,
          pageSize: REG_PAGE_SIZE,
          total: list.state === 'ready' ? list.data.total : 0,
          onPage: setPage,
          onPageSize: () => undefined,
        }}
      />
    </section>
  );
}
