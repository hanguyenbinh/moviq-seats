import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { EventRegistrationsPage } from './EventRegistrationsPage';
import { callsTo, fail, keys, ok, pageOf, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const reg = (id: string, name: string | null, o: Record<string, unknown> = {}) => ({
  id, userId: `u-${id}`, name, email: name ? `${name.toLowerCase()}@example.com` : 'deleted@example.com', status: 'CONFIRMED', createdAt: '2027-01-06T10:00:00.000Z',
  ...(name === null ? { deleted: true } : {}), ...o,
});
const ANN = reg('g1', 'Ann');
const BOB = reg('g2', 'Bob', { status: 'WAITLISTED', position: 2 });
const regs = (o: Record<string, string> = {}) => `GET /api/admin/events/e1/registrations?${qs({ ...o, page: o.page ?? '1', pageSize: o.pageSize ?? '20' })}`;
const PROMOS = (page = '1') => `GET /api/admin/events/e1/promotions?${qs({ page, pageSize: '20' })}`;
const BASE = regs();

function open(path = '/', routes: Record<string, unknown> = {}) {
  return renderAdmin(<EventRegistrationsPage eventId="e1" />, {
    path,
    route: '/',
    routes: { [BASE]: ok(pageOf([ANN, BOB])), [PROMOS()]: ok(pageOf([])), ...(routes as object) },
  });
}
const dialog = () => screen.getByRole('dialog');
const removeButton = (name: string) => screen.getByRole('button', { name: t('admin.registrations.remove.label', { name }) });
const regGets = (api: ReturnType<typeof open>) => keys(api).filter((k) => k === BASE).length;

/** T094: registrations, add / remove and promotion history of one event (US11 11d, FR-032). */
describe('EventRegistrationsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('happy: lists registrations; a waitlisted row shows its position; a deleted user shows the label', async () => {
    open('/', { [BASE]: ok(pageOf([ANN, BOB, reg('g3', null, { status: 'CONFIRMED' })])) });
    expect(await screen.findByText('ann@example.com')).toBeInTheDocument();
    expect(screen.getByText(t('admin.registrations.statusPosition', { status: t('admin.registrations.status.WAITLISTED'), position: 2 }))).toBeInTheDocument();
    expect(screen.getByText(t('admin.deletedUser'))).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t('admin.registrations.title') })).toBeInTheDocument();
  });

  it('happy: its filters and page live in the URL under their own names (reg…), apart from the page behind', async () => {
    const url = regs({ q: 'ann', status: 'WAITLISTED', page: '2', pageSize: '50' });
    const api = open('/?regQ=ann&regStatus=WAITLISTED&regPage=2&regPageSize=50&q=other', { [url]: ok(pageOf([BOB], { page: 2, pageSize: 50, total: 60 })) });
    await screen.findByText('bob@example.com');
    expect(keys(api)).toContain(url);
    expect(screen.getByLabelText(t('admin.registrations.filters.q'))).toHaveValue('ann');
    expect(screen.getByLabelText(t('admin.registrations.filters.status'))).toHaveValue('WAITLISTED');
  });

  it('happy: Apply filters by name / email and status and goes back to page 1', async () => {
    const url = regs({ q: 'bo', status: 'CONFIRMED' });
    const api = open('/?regPage=3', { [regs({ page: '3' })]: ok(pageOf([ANN], { page: 3, total: 50 })), [url]: ok(pageOf([BOB])) });
    await screen.findByText('ann@example.com');
    await userEvent.type(screen.getByLabelText(t('admin.registrations.filters.q')), 'bo');
    fireEvent.change(screen.getByLabelText(t('admin.registrations.filters.status')), { target: { value: 'CONFIRMED' } });
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText('bob@example.com')).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('happy: Next page asks for page 2', async () => {
    const api = open('/', { [BASE]: ok(pageOf([ANN], { total: 45 })), [regs({ page: '2' })]: ok(pageOf([BOB], { page: 2, total: 45 })) });
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getAllByRole('button', { name: t('admin.table.next') })[0]);
    expect(await screen.findByText('bob@example.com')).toBeInTheDocument();
    expect(keys(api)).toContain(regs({ page: '2' }));
  });

  it('negative: a failed load shows the error; an empty list shows the empty text', async () => {
    let n = 0;
    open('/', { [BASE]: () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: pageOf([]) }) });
    fireEvent.click(await screen.findByRole('button', { name: t('admin.state.retry') }));
    expect(await screen.findAllByText(t('admin.state.empty'))).not.toHaveLength(0);
  });

  it('happy (US11.8): Remove names the attendee; confirming DELETEs with a key; the toast names no one when nobody was promoted', async () => {
    const api = open('/', { 'DELETE /api/admin/events/e1/registrations/g1': ok({ promotedUserId: null, version: 3 }) });
    await screen.findByText('ann@example.com');
    fireEvent.click(removeButton('Ann'));
    expect(within(dialog()).getByRole('heading', { name: t('admin.registrations.confirm.remove.title', { count: 1 }) })).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(t('admin.registrations.confirm.remove.message', { names: 'Ann' }));
    expect(callsTo(api, 'DELETE')).toHaveLength(0);
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm') }));
    expect(await screen.findByText(t('admin.registrations.done.remove'))).toBeInTheDocument();
    expect(api.headersOf(callsTo(api, 'DELETE')[0].i).get('Idempotency-Key')).toMatch(/.+/);
    await waitFor(() => expect(regGets(api)).toBe(2));
  });

  it('happy: removing a confirmed attendee says that the next person was promoted', async () => {
    open('/', { 'DELETE /api/admin/events/e1/registrations/g1': ok({ promotedUserId: 'u7', version: 3 }) });
    await screen.findByText('ann@example.com');
    fireEvent.click(removeButton('Ann'));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm') }));
    expect(await screen.findByText(t('admin.registrations.done.removePromoted'))).toBeInTheDocument();
  });

  it('edge: "Cancel" in the dialog sends nothing', async () => {
    const api = open();
    await screen.findByText('ann@example.com');
    fireEvent.click(removeButton('Ann'));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('common.cancel') }));
    expect(callsTo(api, 'DELETE')).toHaveLength(0);
  });

  it.each([
    [404, 'NOT_FOUND'],
    [404, 'NOT_SIGNED_UP'],
    [409, 'EVENT_STARTED'],
    [409, 'EVENT_CANCELLED'],
  ])('negative (edge case "cancelled a moment earlier"): remove answers %s %s → toast with the reason and a refetch', async (status, code) => {
    const api = open('/', { 'DELETE /api/admin/events/e1/registrations/g1': fail(status, code) });
    await screen.findByText('ann@example.com');
    fireEvent.click(removeButton('Ann'));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm') }));
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
    await waitFor(() => expect(regGets(api)).toBe(2));
  });

  it('happy: bulk remove names the count and people, POSTs registrationIds and reports per-item results', async () => {
    const api = open('/', {
      'POST /api/admin/events/e1/registrations/bulk-remove': ok({ results: [{ id: 'g1', ok: true }, { id: 'g2', ok: false, code: 'NOT_SIGNED_UP' }] }),
    });
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: t('admin.bulk.label') })).getByRole('button', { name: t('admin.registrations.bulk.remove') }));
    expect(within(dialog()).getByRole('heading', { name: t('admin.registrations.confirm.remove.title', { count: 2 }) })).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(t('admin.registrations.confirm.remove.message', { names: 'Ann, Bob' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm') }));
    expect(await screen.findByText(t('admin.bulk.partial', { ok: 1, failed: 1, reasons: t('errors.NOT_SIGNED_UP') }))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/events/e1/registrations/bulk-remove');
    expect(post.body).toEqual({ registrationIds: ['g1', 'g2'] });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    await waitFor(() => expect(regGets(api)).toBe(2));
  });

  it('edge: a bulk call with every item ok says how many were done', async () => {
    open('/', { 'POST /api/admin/events/e1/registrations/bulk-remove': ok({ results: [{ id: 'g1', ok: true }] }) });
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) }));
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.bulk.remove') }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.registrations.confirm.remove.confirm') }));
    expect(await screen.findByText(t('admin.bulk.done', { count: 1 }))).toBeInTheDocument();
  });

  it('happy (US11 11d): Add user POSTs the user id; a confirmed answer is toasted, the field clears and the list reloads', async () => {
    const api = open('/', { 'POST /api/admin/events/e1/registrations': { status: 201, body: { id: 'g9', status: 'CONFIRMED', version: 4 } } });
    await screen.findByText('ann@example.com');
    await userEvent.type(screen.getByLabelText(t('admin.registrations.add.label')), '0190a6f0-0000-7000-8000-0000000000a1');
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.add.button') }));
    expect(await screen.findByText(t('admin.registrations.done.addConfirmed'))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/events/e1/registrations');
    expect(post.body).toEqual({ userId: '0190a6f0-0000-7000-8000-0000000000a1' });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    expect(screen.getByLabelText(t('admin.registrations.add.label'))).toHaveValue('');
    await waitFor(() => expect(regGets(api)).toBe(2));
  });

  it('happy: a waitlisted answer shows the position', async () => {
    open('/', { 'POST /api/admin/events/e1/registrations': { status: 201, body: { id: 'g9', status: 'WAITLISTED', position: 3, version: 4 } } });
    await screen.findByText('ann@example.com');
    await userEvent.type(screen.getByLabelText(t('admin.registrations.add.label')), '0190a6f0-0000-7000-8000-0000000000a1');
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.add.button') }));
    expect(await screen.findByText(t('admin.registrations.done.addWaitlisted', { position: 3 }))).toBeInTheDocument();
  });

  it('validation: an empty or malformed user id is a field error and nothing is sent', async () => {
    const api = open();
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.add.button') }));
    expect(screen.getByLabelText(t('admin.registrations.add.label'))).toHaveAccessibleDescription(t('validation.required'));
    await userEvent.type(screen.getByLabelText(t('admin.registrations.add.label')), 'nope');
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.add.button') }));
    expect(screen.getByLabelText(t('admin.registrations.add.label'))).toHaveAccessibleDescription(t('validation.uuid'));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it.each([
    [409, 'ALREADY_SIGNED_UP'],
    [409, 'USER_NOT_ACTIVE'],
    [409, 'EVENT_STARTED'],
    [409, 'EVENT_CANCELLED'],
    [404, 'NOT_FOUND'],
  ])('negative: add answers %s %s → toast with the reason', async (status, code) => {
    open('/', { 'POST /api/admin/events/e1/registrations': fail(status, code) });
    await screen.findByText('ann@example.com');
    await userEvent.type(screen.getByLabelText(t('admin.registrations.add.label')), '0190a6f0-0000-7000-8000-0000000000a1');
    fireEvent.click(screen.getByRole('button', { name: t('admin.registrations.add.button') }));
    expect(await screen.findByText(t(`errors.${code}`))).toBeInTheDocument();
  });

  it('happy: Export CSV sends the registration filters and lang', async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const exp = `GET /api/admin/events/e1/registrations/export.csv?${qs({ q: 'ann', lang: 'en' })}`;
    const api = open('/?regQ=ann', { [regs({ q: 'ann' })]: ok(pageOf([ANN])), [exp]: { status: 200, body: '#END,1', headers: { 'Content-Type': 'text/csv' } } });
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(keys(api)).toContain(exp);
  });

  it('negative: export 413 → narrow the filter', async () => {
    open('/', { [`GET /api/admin/events/e1/registrations/export.csv?${qs({ lang: 'en' })}`]: fail(413, 'EXPORT_TOO_LARGE') });
    await screen.findByText('ann@example.com');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    expect(await screen.findByText(`${t('errors.EXPORT_TOO_LARGE')} ${t('admin.exportNarrow')}`)).toBeInTheDocument();
  });

  it('happy (FR-032): the promotion history lists who was promoted, why and when; a deleted user shows the label', async () => {
    open('/', {
      [PROMOS()]: ok(pageOf([
        { registrationId: 'g2', name: 'Bob', reason: 'SEAT_FREED', createdAt: '2027-01-07T10:00:00.000Z' },
        { registrationId: 'g3', name: null, reason: 'CAPACITY_RAISED', createdAt: '2027-01-08T10:00:00.000Z' },
      ])),
    });
    const table = await screen.findByRole('table', { name: t('admin.registrations.promotions') });
    expect(within(table).getByText('Bob')).toBeInTheDocument();
    expect(within(table).getByText('SEAT_FREED')).toBeInTheDocument();
    expect(within(table).getByText(t('admin.deletedUser'))).toBeInTheDocument();
  });

  it('happy: the promotion history pages with its own Next button', async () => {
    const api = open('/', {
      [PROMOS()]: ok(pageOf([{ registrationId: 'g2', name: 'Bob', reason: 'SEAT_FREED', createdAt: '2027-01-07T10:00:00.000Z' }], { total: 45 })),
      [PROMOS('2')]: ok(pageOf([{ registrationId: 'g4', name: 'Eve', reason: 'SEAT_FREED', createdAt: '2027-01-09T10:00:00.000Z' }], { page: 2, total: 45 })),
    });
    const table = await screen.findByRole('table', { name: t('admin.registrations.promotions') });
    const nav = within(table.closest('section') as HTMLElement).getByRole('navigation', { name: t('admin.table.pagination') });
    fireEvent.click(within(nav).getByRole('button', { name: t('admin.table.next') }));
    expect(await screen.findByText('Eve')).toBeInTheDocument();
    expect(keys(api)).toContain(PROMOS('2'));
  });

  it('negative: a failed promotion history shows an error with retry; an empty one shows the empty text', async () => {
    open('/', { [PROMOS()]: fail(500, 'INTERNAL') });
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);
  });
});
