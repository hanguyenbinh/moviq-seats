import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import i18n from '../i18n';
import { EventDrawer } from './EventDrawer';
import { callsTo, fail, keys, ok, pageOf, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const DETAIL = 'GET /api/admin/events/e1';
const REGS = `GET /api/admin/events/e1/registrations?${qs({ page: '1', pageSize: '20' })}`;
const PROMOS = `GET /api/admin/events/e1/promotions?${qs({ page: '1', pageSize: '20' })}`;
const PATCH = 'PATCH /api/admin/events/e1';
const STARTS = '2027-03-01T10:00:00.000Z';
const pad = (n: number) => String(n).padStart(2, '0');
/** The `datetime-local` value of an instant in the browser time zone. */
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const futureLocal = (days: number) => local(new Date(Date.now() + days * 86400000));
const detail = (o: Record<string, unknown> = {}) => ({
  id: 'e1', title: 'Standup', startsAt: STARTS, capacity: 10, confirmedCount: 8, waitlistCount: 3, status: 'SCHEDULED', started: false,
  organizerName: 'Lan', organizerId: 'o1', fillRate: 0.8, version: 7, detailsVersion: 4, ...o,
});

function open(routes: Record<string, unknown> = {}, eventId: string | null = 'e1') {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  const api = renderAdmin(<EventDrawer eventId={eventId} onClose={onClose} onChanged={onChanged} />, {
    path: '/',
    route: '/',
    routes: { [DETAIL]: ok(detail()), [REGS]: ok(pageOf([])), [PROMOS]: ok(pageOf([])), ...(routes as object) },
  });
  return { api, onClose, onChanged };
}
const title = () => screen.findByLabelText(t('admin.events.drawer.title'));
const field = (k: string) => screen.getByLabelText(t(`admin.events.drawer.${k}`));
const save = () => screen.getByRole('button', { name: t('admin.events.drawer.save') });
const lastDialog = () => screen.getAllByRole('dialog').slice(-1)[0];
const detailGets = (api: ReturnType<typeof open>['api']) => keys(api).filter((k) => k === DETAIL).length;

/** T094: event detail / create drawer (US11 11c, FR-031, FR-025). */
describe('EventDrawer (edit)', () => {
  it('happy: loads the event into labelled fields and shows organizer and counts', async () => {
    open();
    expect(await title()).toHaveValue('Standup');
    expect(field('startsAt')).toHaveValue(local(new Date(STARTS)));
    expect(field('capacity')).toHaveValue(10);
    expect(screen.getByText('Lan')).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('happy: the registrations and the promotion history of the event are in the drawer', async () => {
    const { api } = open();
    await title();
    expect(await screen.findByRole('heading', { name: t('admin.registrations.title') })).toBeInTheDocument();
    await waitFor(() => expect(keys(api)).toEqual(expect.arrayContaining([REGS, PROMOS])));
  });

  it('negative: an unknown event shows the not-found page and does not load registrations', async () => {
    const { api } = open({ [DETAIL]: fail(404, 'NOT_FOUND') });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
    expect(keys(api)).not.toContain(REGS);
  });

  it('negative: a 500 on load shows an alert', async () => {
    open({ [DETAIL]: fail(500, 'INTERNAL') });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.INTERNAL'));
  });

  it('happy (US11.3): raising the capacity PATCHes capacity only, with If-Match and a key; promoted names are toasted', async () => {
    const { api, onChanged } = open({ [PATCH]: ok({ event: detail({ capacity: 12 }), promotedUserIds: ['u3', 'u4'], promotedNames: ['Cy', 'Di'] }) });
    fireEvent.change(await screen.findByLabelText(t('admin.events.drawer.capacity')), { target: { value: '12' } });
    fireEvent.click(save());
    expect(await screen.findByText(t('admin.events.done.promoted', { names: 'Cy, Di' }))).toBeInTheDocument();
    const [patch] = callsTo(api, PATCH);
    expect(patch.body).toEqual({ capacity: 12 });
    expect(api.headersOf(patch.i).get('If-Match')).toBe('"4"');
    expect(api.headersOf(patch.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(detailGets(api)).toBe(2));
  });

  it('happy: a title and start change are sent trimmed / as an ISO instant; nobody promoted → plain "Saved."', async () => {
    const start = futureLocal(30);
    const { api } = open({ [PATCH]: ok({ event: detail(), promotedUserIds: [], promotedNames: [] }) });
    await userEvent.clear(await title());
    await userEvent.type(field('title'), ' New title ');
    fireEvent.change(field('startsAt'), { target: { value: start } });
    fireEvent.click(save());
    expect(await screen.findByText(t('admin.saved'))).toBeInTheDocument();
    expect(callsTo(api, PATCH)[0].body).toEqual({ title: 'New title', startsAt: new Date(start).toISOString() });
  });

  it('negative (US11.3): 409 CAPACITY_BELOW_CONFIRMED is a field error on capacity with the confirmed number', async () => {
    open({ [PATCH]: { status: 409, body: { code: 'CAPACITY_BELOW_CONFIRMED', params: { confirmed: 8 } } } });
    fireEvent.change(await screen.findByLabelText(t('admin.events.drawer.capacity')), { target: { value: '5' } });
    fireEvent.click(save());
    await waitFor(() => expect(field('capacity')).toHaveAccessibleDescription(t('errors.CAPACITY_BELOW_CONFIRMED', { confirmed: 8 })));
    expect(field('capacity')).toHaveAccessibleDescription(expect.stringContaining('8'));
  });

  it('negative: 400 START_IN_PAST is a field error on the start', async () => {
    open({ [PATCH]: fail(400, 'START_IN_PAST') });
    fireEvent.change(await screen.findByLabelText(t('admin.events.drawer.startsAt')), { target: { value: futureLocal(5) } });
    fireEvent.click(save());
    await waitFor(() => expect(field('startsAt')).toHaveAccessibleDescription(t('errors.START_IN_PAST')));
  });

  it('negative: 400 VALIDATION_FAILED shows each rule under its field', async () => {
    open({ [PATCH]: { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'title', rule: 'maxLength', params: { max: 200 } }] } } });
    fireEvent.change(await title(), { target: { value: 'x' } });
    fireEvent.click(save());
    await waitFor(() => expect(field('title')).toHaveAccessibleDescription(t('validation.maxLength', { max: 200 })));
  });

  it('negative (FR-025): 412 shows the banner; Reload brings the fresh values', async () => {
    let gets = 0;
    open({
      [DETAIL]: () => (++gets === 1 ? { status: 200, body: detail() } : { status: 200, body: detail({ title: 'Fresh', detailsVersion: 9 }) }),
      [PATCH]: fail(412, 'VERSION_CONFLICT'),
    });
    fireEvent.change(await title(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent(t('admin.conflict.banner'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.conflict.reload') }));
    await waitFor(() => expect(field('title')).toHaveValue('Fresh'));
  });

  it('negative: 428 → toast and the form reloads', async () => {
    const { api } = open({ [PATCH]: fail(428, 'PRECONDITION_REQUIRED') });
    fireEvent.change(await title(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByText(t('errors.PRECONDITION_REQUIRED'))).toBeInTheDocument();
    await waitFor(() => expect(detailGets(api)).toBe(2));
  });

  it.each(['EVENT_STARTED', 'EVENT_CANCELLED'])('negative: 409 %s → toast and the event is fetched again', async (code) => {
    const { api } = open({ [PATCH]: fail(409, code) });
    fireEvent.change(await title(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
    await waitFor(() => expect(detailGets(api)).toBe(2));
  });

  it('happy (US11.4): Cancel event names the event, then POSTs /cancel with a key; toast, reload, list reloads', async () => {
    const { api, onChanged } = open({ 'POST /api/admin/events/e1/cancel': ok({ id: 'e1', version: 8 }) });
    await title();
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.drawer.cancel') }));
    expect(within(lastDialog()).getByRole('heading', { name: t('admin.events.confirm.cancel.title', { count: 1 }) })).toBeInTheDocument();
    expect(lastDialog()).toHaveTextContent(t('admin.events.confirm.cancel.message', { names: 'Standup' }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
    fireEvent.click(within(lastDialog()).getByRole('button', { name: t('admin.events.confirm.cancel.confirm') }));
    expect(await screen.findByText(t('admin.events.done.cancel'))).toBeInTheDocument();
    expect(api.headersOf(callsTo(api, 'POST /api/admin/events/e1/cancel')[0].i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(detailGets(api)).toBe(2));
  });

  it('edge: "Cancel" in the dialog sends nothing', async () => {
    const { api } = open();
    await title();
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.drawer.cancel') }));
    fireEvent.click(within(lastDialog()).getByRole('button', { name: t('common.cancel') }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it.each([
    [409, 'EVENT_STARTED'],
    [409, 'EVENT_CANCELLED'],
    [404, 'NOT_FOUND'],
  ])('negative: cancel answers %s %s → toast and refetch', async (status, code) => {
    const { api } = open({ 'POST /api/admin/events/e1/cancel': fail(status, code) });
    await title();
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.drawer.cancel') }));
    fireEvent.click(within(lastDialog()).getByRole('button', { name: t('admin.events.confirm.cancel.confirm') }));
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
    await waitFor(() => expect(detailGets(api)).toBe(2));
  });

  it('edge: a cancelled event has no Cancel button and shows the cancelled label', async () => {
    open({ [DETAIL]: ok(detail({ status: 'CANCELLED' })) });
    await title();
    expect(screen.queryByRole('button', { name: t('admin.events.drawer.cancel') })).toBeNull();
    expect(screen.getAllByText(t('admin.events.state.CANCELLED')).length).toBeGreaterThan(0);
  });

  it('edge: an unknown outcome on Save is retried automatically with the same Idempotency-Key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const { api } = open({ [PATCH]: () => (++n === 1 ? { status: 504 } : { status: 200, body: { event: detail(), promotedUserIds: [], promotedNames: [] } }) });
    fireEvent.change(await title(), { target: { value: 'Mine' } });
    fireEvent.click(save());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await screen.findByText(t('admin.saved'));
    expect(screen.queryByText(t('errors.UNKNOWN_OUTCOME'))).toBeNull();
    const [a, b] = callsTo(api, PATCH);
    expect(api.headersOf(b.i).get('Idempotency-Key')).toBe(api.headersOf(a.i).get('Idempotency-Key'));
  });
});

async function openCreate(routes: Record<string, unknown> = {}) {
  const r = open(routes, null);
  await screen.findByRole('dialog');
  return r;
}

describe('EventDrawer (create)', () => {
  const ORG = '0190a6f0-0000-7000-8000-0000000000a1';
  const submit = () => fireEvent.click(screen.getByRole('button', { name: t('admin.events.drawer.create') }));
  const fill = async (start = futureLocal(10)) => {
    await userEvent.type(field('title'), ' Launch ');
    fireEvent.change(field('startsAt'), { target: { value: start } });
    await userEvent.type(field('capacity'), '25');
    await userEvent.type(field('organizerId'), ORG);
    return start;
  };

  it('happy: POST /api/admin/events with the organizer; 201 → toast, list reloads, drawer closes', async () => {
    const { api, onClose, onChanged } = await openCreate({ 'POST /api/admin/events': { status: 201, body: { id: 'e9', version: 1 } } });
    const start = await fill();
    submit();
    expect(await screen.findByText(t('admin.events.done.create'))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/events');
    expect(post.body).toEqual({ title: 'Launch', startsAt: new Date(start).toISOString(), capacity: 25, organizerId: ORG });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(keys(api)).not.toContain(DETAIL);
    expect(screen.queryByRole('heading', { name: t('admin.registrations.title') })).toBeNull();
  });

  it('validation: empty fields are field errors and nothing is sent', async () => {
    const { api } = await openCreate({});
    submit();
    for (const k of ['title', 'startsAt', 'capacity', 'organizerId']) expect(field(k)).toHaveAccessibleDescription(t('validation.required'));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it('validation: a past start, a start over 2 years away, a fraction, 0 and over 100000 are refused locally', async () => {
    const { api } = await openCreate({});
    await fill(local(new Date(Date.now() - 86400000)));
    submit();
    expect(field('startsAt')).toHaveAccessibleDescription(t('errors.START_IN_PAST'));
    fireEvent.change(field('startsAt'), { target: { value: futureLocal(900) } });
    fireEvent.change(field('capacity'), { target: { value: '2.5' } });
    submit();
    expect(field('startsAt')).toHaveAccessibleDescription(t('validation.maxFuture', { days: 730 }));
    expect(field('capacity')).toHaveAccessibleDescription(t('validation.integer'));
    fireEvent.change(field('capacity'), { target: { value: '100001' } });
    submit();
    expect(field('capacity')).toHaveAccessibleDescription(t('validation.max', { max: 100000 }));
    fireEvent.change(field('capacity'), { target: { value: '0' } });
    submit();
    expect(field('capacity')).toHaveAccessibleDescription(t('validation.min', { min: 1 }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it('validation: a title over 200 characters and an organizer id that is not a uuid are refused locally', async () => {
    await openCreate({});
    await fill();
    fireEvent.change(field('title'), { target: { value: 'x'.repeat(201) } });
    fireEvent.change(field('organizerId'), { target: { value: 'nope' } });
    submit();
    expect(field('title')).toHaveAccessibleDescription(t('validation.maxLength', { max: 200 }));
    expect(field('organizerId')).toHaveAccessibleDescription(t('validation.uuid'));
  });

  it.each([
    [404, 'NOT_FOUND'],
    [409, 'USER_NOT_ACTIVE'],
  ])('negative: %s %s (organizer) is a toast and the drawer stays open', async (status, code) => {
    const { onClose } = await openCreate({ 'POST /api/admin/events': fail(status, code) });
    await fill();
    submit();
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('negative: a 400 START_IN_PAST from the server is a field error on the start', async () => {
    await openCreate({ 'POST /api/admin/events': fail(400, 'START_IN_PAST') });
    await fill();
    submit();
    await waitFor(() => expect(field('startsAt')).toHaveAccessibleDescription(t('errors.START_IN_PAST')));
  });

  it('negative: a 400 VALIDATION_FAILED from the server shows its rules under the fields', async () => {
    await openCreate({ 'POST /api/admin/events': { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'capacity', rule: 'max', params: { max: 100000 } }] } } });
    await fill();
    submit();
    await waitFor(() => expect(field('capacity')).toHaveAccessibleDescription(t('validation.max', { max: 100000 })));
  });
});
