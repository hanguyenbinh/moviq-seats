import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import i18n from '../i18n';
import { UserDrawer } from './UserDrawer';
import { callsTo, fail, keys, ok, pageOf, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const DETAIL = 'GET /api/admin/users/u1';
const REGS = `GET /api/admin/users/u1/registrations?${qs({ page: '1', pageSize: '20' })}`;
const detail = (o: Record<string, unknown> = {}) => ({
  id: 'u1', name: 'Ann', email: 'ann@example.com', role: 'USER', status: 'ACTIVE', createdAt: '2027-01-05T10:00:00.000Z', detailsVersion: 4, ...o,
});
const REG = { id: 'g1', eventId: 'e1', eventTitle: 'Meetup', status: 'WAITLISTED', position: 2, createdAt: '2027-01-06T10:00:00.000Z' };

function open(routes: Record<string, unknown> = {}, userId: string | null = 'u1') {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  const api = renderAdmin(<UserDrawer userId={userId} onClose={onClose} onChanged={onChanged} />, {
    path: '/',
    route: '/',
    routes: { [DETAIL]: ok(detail()), [REGS]: ok(pageOf([REG])), ...(routes as object) },
  });
  return { api, onClose, onChanged };
}
const name = () => screen.findByLabelText(t('admin.users.drawer.name'));
const save = () => screen.getByRole('button', { name: t('admin.users.drawer.save') });
const dialogs = () => screen.getAllByRole('dialog');
const confirmDialog = () => dialogs()[dialogs().length - 1];

/** T094: user detail / create drawer (US11 11b, FR-030, FR-025 412 banner, FR-036). */
describe('UserDrawer (edit)', () => {
  it('happy: loads the user into labelled fields and lists the registrations', async () => {
    open();
    expect(await name()).toHaveValue('Ann');
    expect(screen.getByLabelText(t('admin.users.drawer.email'))).toHaveValue('ann@example.com');
    expect(screen.getByLabelText(t('admin.users.drawer.role'))).toHaveValue('USER');
    expect(await screen.findByText('Meetup')).toBeInTheDocument();
    expect(screen.getByText(t('admin.registrations.statusPosition', { status: t('admin.registrations.status.WAITLISTED'), position: 2 }))).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('edge: no registrations shows the empty text', async () => {
    open({ [REGS]: ok(pageOf([])) });
    expect(await screen.findByText(t('admin.users.drawer.noRegistrations'))).toBeInTheDocument();
  });

  it('edge: the registrations status filter and paging go to the server', async () => {
    const filtered = `GET /api/admin/users/u1/registrations?${qs({ status: 'CONFIRMED', page: '1', pageSize: '20' })}`;
    const { api } = open({ [filtered]: ok(pageOf([])) });
    await screen.findByText('Meetup');
    fireEvent.change(screen.getByLabelText(t('admin.registrations.filters.status')), { target: { value: 'CONFIRMED' } });
    await waitFor(() => expect(keys(api)).toContain(filtered));
  });

  it('negative: an unknown user shows the not-found page', async () => {
    open({ [DETAIL]: fail(404, 'NOT_FOUND') });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
  });

  it('negative: a malformed id (400 on the id) also shows the not-found page', async () => {
    open({ [DETAIL]: { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'id', rule: 'uuid' }] } } });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
  });

  it('negative: another load failure shows an alert', async () => {
    open({ [DETAIL]: fail(500, 'INTERNAL') });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.INTERNAL'));
  });

  it('happy: Save PATCHes only the changed fields with If-Match = detailsVersion and an Idempotency-Key, then reloads', async () => {
    const { api, onChanged } = open({ 'PATCH /api/admin/users/u1': ok({ id: 'u1', detailsVersion: 5 }) });
    await userEvent.clear(await name());
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.name')), '  Annie ');
    fireEvent.click(save());
    expect(await screen.findByText(t('admin.saved'))).toBeInTheDocument();
    const [patch] = callsTo(api, 'PATCH /api/admin/users/u1');
    expect(patch.body).toEqual({ name: 'Annie' });
    expect(api.headersOf(patch.i).get('If-Match')).toBe('"4"');
    expect(api.headersOf(patch.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(keys(api).filter((k) => k === DETAIL)).toHaveLength(2));
  });

  it('happy: a role change is sent as role only', async () => {
    const { api } = open({ 'PATCH /api/admin/users/u1': ok({ id: 'u1', detailsVersion: 5 }) });
    await name();
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.role')), { target: { value: 'ADMIN' } });
    fireEvent.click(save());
    await screen.findByText(t('admin.saved'));
    expect(callsTo(api, 'PATCH /api/admin/users/u1')[0].body).toEqual({ role: 'ADMIN' });
  });

  it('negative (FR-025): 412 shows the "changed by someone else" banner and Reload brings the fresh values', async () => {
    let gets = 0;
    open({
      [DETAIL]: () => (++gets === 1 ? { status: 200, body: detail() } : { status: 200, body: detail({ name: 'Annie', detailsVersion: 6 }) }),
      'PATCH /api/admin/users/u1': fail(412, 'VERSION_CONFLICT'),
    });
    fireEvent.change(await name(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent(t('admin.conflict.banner'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.conflict.reload') }));
    await waitFor(() => expect(screen.getByLabelText(t('admin.users.drawer.name'))).toHaveValue('Annie'));
    expect(screen.queryByText(t('admin.conflict.banner'))).toBeNull();
  });

  it('negative: 428 PRECONDITION_REQUIRED is a bug — toast and the form reloads', async () => {
    const { api } = open({ 'PATCH /api/admin/users/u1': fail(428, 'PRECONDITION_REQUIRED') });
    fireEvent.change(await name(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByText(t('errors.PRECONDITION_REQUIRED'))).toBeInTheDocument();
    await waitFor(() => expect(keys(api).filter((k) => k === DETAIL)).toHaveLength(2));
  });

  it('negative: 409 EMAIL_TAKEN is a field error on email', async () => {
    open({ 'PATCH /api/admin/users/u1': fail(409, 'EMAIL_TAKEN') });
    await name();
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.email')), { target: { value: 'bob@example.com' } });
    fireEvent.click(save());
    const email = screen.getByLabelText(t('admin.users.drawer.email'));
    await waitFor(() => expect(email).toHaveAccessibleDescription(t('errors.EMAIL_TAKEN')));
    expect(email).toBeInvalid();
  });

  it('negative: 400 VALIDATION_FAILED puts each server rule under its field', async () => {
    open({
      'PATCH /api/admin/users/u1': { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'name', rule: 'maxLength', params: { max: 100 } }] } },
    });
    fireEvent.change(await name(), { target: { value: 'x' } });
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByLabelText(t('admin.users.drawer.name'))).toHaveAccessibleDescription(t('validation.maxLength', { max: 100 })));
  });

  it.each(['SELF_ACTION', 'LAST_ADMIN', 'USER_DELETED'])('negative: 409 %s is a toast with the reason', async (code) => {
    open({ 'PATCH /api/admin/users/u1': fail(409, code) });
    await name();
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.role')), { target: { value: 'ADMIN' } });
    fireEvent.click(save());
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
  });

  it('edge: an unknown outcome on Save is retried automatically with the same Idempotency-Key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const { api } = open({ 'PATCH /api/admin/users/u1': () => (++n === 1 ? { status: 504 } : { status: 200, body: { id: 'u1', detailsVersion: 5 } }) });
    fireEvent.change(await name(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(await screen.findByText(t('admin.saved'))).toBeInTheDocument();
    expect(screen.queryByText(t('errors.UNKNOWN_OUTCOME'))).toBeNull();
    const [a, b] = callsTo(api, 'PATCH /api/admin/users/u1');
    expect(api.headersOf(b.i).get('Idempotency-Key')).toBe(api.headersOf(a.i).get('Idempotency-Key'));
  });

  it('edge: 500 INTERNAL toasts the message with the request id', async () => {
    open({ 'PATCH /api/admin/users/u1': { status: 500, body: { code: 'INTERNAL', requestId: 'req-9' } } });
    fireEvent.change(await name(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByText(`${t('errors.INTERNAL')} ${t('admin.requestId', { id: 'req-9' })}`)).toBeInTheDocument();
  });

  it('happy: Disable asks first (naming the user), then POSTs and reloads', async () => {
    const { api, onChanged } = open({ 'POST /api/admin/users/u1/disable': ok({ id: 'u1', status: 'DISABLED' }) });
    await name();
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.disable') }));
    const d = confirmDialog();
    expect(within(d).getByRole('heading', { name: t('admin.users.confirm.disable.title', { count: 1 }) })).toBeInTheDocument();
    expect(d).toHaveTextContent(t('admin.users.confirm.disable.message', { names: 'Ann' }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
    fireEvent.click(within(d).getByRole('button', { name: t('admin.users.confirm.disable.confirm') }));
    expect(await screen.findByText(t('admin.users.done.disable'))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/users/u1/disable');
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalled();
  });

  it('happy: a disabled user offers Enable, not Disable', async () => {
    const { api } = open({
      [DETAIL]: ok(detail({ status: 'DISABLED' })),
      'POST /api/admin/users/u1/enable': ok({ id: 'u1', status: 'ACTIVE' }),
    });
    await name();
    expect(screen.queryByRole('button', { name: t('admin.users.drawer.disable') })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.enable') }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.enable.confirm') }));
    expect(await screen.findByText(t('admin.users.done.enable'))).toBeInTheDocument();
    expect(callsTo(api, 'POST /api/admin/users/u1/enable')).toHaveLength(1);
  });

  it('negative: disabling yourself or the last admin shows the reason; "Cancel" in the dialog sends nothing', async () => {
    const { api } = open({ 'POST /api/admin/users/u1/disable': fail(409, 'LAST_ADMIN') });
    await name();
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.disable') }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('common.cancel') }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.disable') }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.disable.confirm') }));
    expect(await screen.findByText(t('errors.LAST_ADMIN'))).toBeInTheDocument();
  });

  it('negative: 404 NOT_FOUND on a mutation is a toast and a refetch', async () => {
    const { api } = open({ 'POST /api/admin/users/u1/disable': fail(404, 'NOT_FOUND') });
    await name();
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.disable') }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.disable.confirm') }));
    expect(await screen.findByText(t('errors.NOT_FOUND'))).toBeInTheDocument();
    await waitFor(() => expect(keys(api).filter((k) => k === DETAIL)).toHaveLength(2));
  });

  it('happy: Delete asks first, then DELETEs, toasts, reloads the list and closes the drawer', async () => {
    const { api, onClose, onChanged } = open({ 'DELETE /api/admin/users/u1': { status: 202, body: { id: 'u1' } } });
    await name();
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.delete') }));
    expect(confirmDialog()).toHaveTextContent(t('admin.users.confirm.delete.message', { names: 'Ann' }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.delete.confirm') }));
    expect(await screen.findByText(t('admin.users.done.delete'))).toBeInTheDocument();
    expect(callsTo(api, 'DELETE /api/admin/users/u1')).toHaveLength(1);
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('happy: Reset password checks the length, asks first, then POSTs the temporary password', async () => {
    const { api } = open({ 'POST /api/admin/users/u1/reset-password': { status: 204 } });
    await name();
    const reset = screen.getByRole('button', { name: t('admin.users.drawer.reset') });
    fireEvent.click(reset);
    expect(screen.getByLabelText(t('admin.users.drawer.temporaryPassword'))).toHaveAccessibleDescription(t('validation.required'));
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.temporaryPassword')), { target: { value: 'short' } });
    fireEvent.click(reset);
    expect(screen.getByLabelText(t('admin.users.drawer.temporaryPassword'))).toHaveAccessibleDescription(t('validation.minLength', { min: 8 }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.temporaryPassword')), { target: { value: 'Temp-pass-1' } });
    fireEvent.click(reset);
    expect(confirmDialog()).toHaveTextContent(t('admin.users.confirm.reset.message', { name: 'Ann' }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.reset.confirm') }));
    expect(await screen.findByText(t('admin.users.done.reset'))).toBeInTheDocument();
    expect(callsTo(api, 'POST /api/admin/users/u1/reset-password')[0].body).toEqual({ temporaryPassword: 'Temp-pass-1' });
    expect(screen.getByLabelText(t('admin.users.drawer.temporaryPassword'))).toHaveValue('');
  });

  it('negative: reset password on yourself → SELF_ACTION toast', async () => {
    open({ 'POST /api/admin/users/u1/reset-password': fail(409, 'SELF_ACTION') });
    await name();
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.temporaryPassword')), { target: { value: 'Temp-pass-1' } });
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.reset') }));
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: t('admin.users.confirm.reset.confirm') }));
    expect(await screen.findByText(t('errors.SELF_ACTION'))).toBeInTheDocument();
  });

  it('edge: a deleted user is read-only with the localized label and no actions', async () => {
    open({ [DETAIL]: ok(detail({ name: null, deleted: true, status: 'DELETED' })) });
    expect(await screen.findByText(t('admin.users.drawer.deletedNote'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('admin.users.drawer.save') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('admin.users.drawer.delete') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('admin.users.drawer.reset') })).toBeNull();
  });
});

async function openCreate(routes: Record<string, unknown> = {}) {
  const r = open(routes, null);
  await screen.findByRole('dialog');
  return r;
}

describe('UserDrawer (create)', () => {
  const fill = async (o: { name?: string; email?: string; password?: string } = {}) => {
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.name')), o.name ?? 'Cy');
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.email')), o.email ?? 'cy@example.com');
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.temporaryPassword')), o.password ?? 'Temp-pass-1');
  };
  const submit = () => fireEvent.click(screen.getByRole('button', { name: t('admin.users.drawer.create') }));

  it('happy: POST /api/admin/users with the form, 201 → toast, reload the list, close', async () => {
    const { api, onClose, onChanged } = await openCreate({ 'POST /api/admin/users': { status: 201, body: { id: 'u9' } } });
    expect(screen.getByRole('dialog', { name: t('admin.users.drawer.titleCreate') })).toBeInTheDocument();
    await fill({ name: ' Cy ' });
    fireEvent.change(screen.getByLabelText(t('admin.users.drawer.role')), { target: { value: 'ADMIN' } });
    submit();
    expect(await screen.findByText(t('admin.users.done.create'))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/users');
    expect(post.body).toEqual({ name: 'Cy', email: 'cy@example.com', role: 'ADMIN', temporaryPassword: 'Temp-pass-1' });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(keys(api)).not.toContain(DETAIL);
  });

  it('validation: empty name and email and a short password are field errors; nothing is sent', async () => {
    const { api } = await openCreate({});
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.temporaryPassword')), 'abc');
    submit();
    expect(screen.getByLabelText(t('admin.users.drawer.name'))).toHaveAccessibleDescription(t('validation.required'));
    expect(screen.getByLabelText(t('admin.users.drawer.email'))).toHaveAccessibleDescription(t('validation.required'));
    expect(screen.getByLabelText(t('admin.users.drawer.temporaryPassword'))).toHaveAccessibleDescription(t('validation.minLength', { min: 8 }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it('negative: 409 EMAIL_TAKEN shows under the email and the drawer stays open', async () => {
    const { onClose } = await openCreate({ 'POST /api/admin/users': fail(409, 'EMAIL_TAKEN') });
    await fill();
    submit();
    await waitFor(() => expect(screen.getByLabelText(t('admin.users.drawer.email'))).toHaveAccessibleDescription(t('errors.EMAIL_TAKEN')));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('edge: automatic retries and a second Save of the same form reuse the key; an edited form gets a new key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const { api } = await openCreate({ 'POST /api/admin/users': () => (++n <= 8 ? { status: 502 } : { status: 201, body: { id: 'u9' } }) });
    await fill();
    submit();
    await act(() => vi.advanceTimersByTimeAsync(8000));
    await screen.findByText(t('errors.UNKNOWN_OUTCOME'));
    expect(callsTo(api, 'POST /api/admin/users')).toHaveLength(4);
    await waitFor(() => expect(submitEnabled()).toBe(true));
    submit();
    await act(() => vi.advanceTimersByTimeAsync(8000));
    await waitFor(() => expect(callsTo(api, 'POST /api/admin/users')).toHaveLength(8));
    await waitFor(() => expect(submitEnabled()).toBe(true));
    await userEvent.type(screen.getByLabelText(t('admin.users.drawer.name')), 'x');
    await waitFor(() => expect(submitEnabled()).toBe(true));
    submit();
    await waitFor(() => expect(callsTo(api, 'POST /api/admin/users')).toHaveLength(9));
    const keysUsed = callsTo(api, 'POST /api/admin/users').map((c) => api.headersOf(c.i).get('Idempotency-Key'));
    expect(new Set(keysUsed.slice(0, 8)).size).toBe(1);
    expect(keysUsed[8]).not.toBe(keysUsed[0]);
  });
});

const submitEnabled = () => !(screen.getByRole('button', { name: i18n.t('admin.users.drawer.create') as string }) as HTMLButtonElement).disabled;
