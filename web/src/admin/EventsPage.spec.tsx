import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { EventsPage } from './EventsPage';
import { callsTo, fail, keys, ok, pageOf, qs, renderAdmin, where } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const ev = (id: string, title: string, o: Record<string, unknown> = {}) => ({
  id, title, startsAt: '2027-03-01T10:00:00.000Z', capacity: 10, confirmedCount: 2, waitlistCount: 1, status: 'SCHEDULED', organizerName: 'Lan', fillRate: 0.2, ...o,
});
const STAND = ev('e1', 'Standup');
const GAMES = ev('e2', 'Games', { capacity: 4, confirmedCount: 4, waitlistCount: 0, fillRate: 1 });
const list = ({ page = '1', pageSize = '20', ...f }: Record<string, string> = {}) => `GET /api/admin/events?${qs({ ...f, page, pageSize })}`;
const BASE = list();
const open = (path = '/admin/events', routes = {}, route = '/admin/events') =>
  renderAdmin(<EventsPage />, { path, route, routes: { [BASE]: ok(pageOf([STAND, GAMES])), ...routes } });
const dialog = () => screen.getByRole('dialog');

/** T094: events list (US11 11c, FR-031, FR-035). */
describe('EventsPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('happy: lists events with seats, waitlist, organizer, status and fill rate; the title links to the drawer', async () => {
    open();
    expect(await screen.findByRole('link', { name: 'Standup' })).toHaveAttribute('href', '/admin/events/e1');
    expect(screen.getByText('2 / 10')).toBeInTheDocument();
    expect(screen.getByText('4 / 4')).toBeInTheDocument();
    expect(screen.getAllByText(t('admin.events.state.SCHEDULED'))).toHaveLength(2);
    expect(screen.getAllByText('Lan')).toHaveLength(2);
    expect(screen.getByText(t('admin.dashboard.fillRate', { rate: 1 }))).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t('admin.events.title') })).toBeInTheDocument();
  });

  it('edge: a cancelled event shows the cancelled label', async () => {
    open('/admin/events', { [BASE]: ok(pageOf([ev('e3', 'Old', { status: 'CANCELLED' })])) });
    expect(await screen.findByText(t('admin.events.state.CANCELLED'))).toBeInTheDocument();
  });

  it('happy: every filter, the sort and the page come from the URL', async () => {
    const q = { q: 'stand', status: 'upcoming', organizerId: 'o1', full: 'true', hasWaitlist: 'true', sort: 'fillRate:desc', page: '2', pageSize: '50' };
    const url = list(q);
    const api = open(`/admin/events?${qs(q)}`, { [url]: ok(pageOf([STAND], { page: 2, pageSize: 50, total: 60 })) });
    await screen.findByText('Standup');
    expect(keys(api)).toContain(url);
    expect(screen.getByLabelText(t('admin.events.filters.q'))).toHaveValue('stand');
    expect(screen.getByLabelText(t('admin.events.filters.status'))).toHaveValue('upcoming');
    expect(screen.getByLabelText(t('admin.events.filters.organizerId'))).toHaveValue('o1');
    expect(screen.getByLabelText(t('admin.events.filters.full'))).toBeChecked();
    expect(screen.getByLabelText(t('admin.events.filters.hasWaitlist'))).toBeChecked();
  });

  it('happy: Apply sends the filters; the date range sends next-day midnight as `to`', async () => {
    const url = list({ q: 'g', status: 'past', from: new Date(2027, 0, 10).toISOString(), to: new Date(2027, 0, 12).toISOString(), full: 'true' });
    const api = open('/admin/events', { [url]: ok(pageOf([GAMES])) });
    await screen.findByText('Standup');
    await userEvent.type(screen.getByLabelText(t('admin.events.filters.q')), 'g');
    fireEvent.change(screen.getByLabelText(t('admin.events.filters.status')), { target: { value: 'past' } });
    fireEvent.change(screen.getByLabelText(t('admin.events.filters.from')), { target: { value: '2027-01-10' } });
    fireEvent.change(screen.getByLabelText(t('admin.events.filters.to')), { target: { value: '2027-01-11' } });
    fireEvent.click(screen.getByLabelText(t('admin.events.filters.full')));
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText('Games')).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('happy: Clear drops every filter', async () => {
    open('/admin/events?q=x', { [list({ q: 'x' })]: ok(pageOf([STAND])) });
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.clear') }));
    await waitFor(() => expect(screen.getByLabelText(t('admin.events.filters.q'))).toHaveValue(''));
    expect(await screen.findByText('Games')).toBeInTheDocument();
  });

  it('happy: the start, title and fill-rate headers sort; the other headers do not', async () => {
    const byFill = list({ sort: 'fillRate:asc' });
    const api = open('/admin/events', { [byFill]: ok(pageOf([STAND])) });
    await screen.findByText('Standup');
    expect(screen.queryByRole('button', { name: t('admin.events.col.organizer') })).toBeNull();
    expect(screen.getByRole('button', { name: t('admin.events.col.title') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('admin.events.col.startsAt') })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.col.fillRate') }));
    await waitFor(() => expect(keys(api)).toContain(byFill));
  });

  it('edge: a failed load shows retry, then an empty list shows the empty text', async () => {
    let n = 0;
    open('/admin/events', { [BASE]: () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: pageOf([]) }) });
    fireEvent.click(await screen.findByRole('button', { name: t('admin.state.retry') }));
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
  });

  it('happy (US11.4): bulk cancel names the count and the titles, then POSTs the ids with a key and reports the result', async () => {
    const api = open('/admin/events', { 'POST /api/admin/events/bulk-cancel': ok({ results: [{ id: 'e1', ok: true }, { id: 'e2', ok: false, code: 'EVENT_STARTED' }] }) });
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: t('admin.bulk.label') })).getByRole('button', { name: t('admin.events.bulk.cancel') }));
    expect(within(dialog()).getByRole('heading', { name: t('admin.events.confirm.cancel.title', { count: 2 }) })).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(t('admin.events.confirm.cancel.message', { names: 'Standup, Games' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.events.confirm.cancel.confirm') }));
    expect(await screen.findByText(t('admin.bulk.partial', { ok: 1, failed: 1, reasons: t('errors.EVENT_STARTED') }))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/events/bulk-cancel');
    expect(post.body).toEqual({ ids: ['e1', 'e2'] });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
  });

  it('edge: "Cancel" in the confirm dialog sends nothing', async () => {
    const api = open();
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Standup' }) }));
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.bulk.cancel') }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('common.cancel') }));
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it('validation: more than 50 selected events disable bulk cancel and say why (contracts: ids 1–50)', async () => {
    const many = Array.from({ length: 51 }, (_, i) => ev(`e${i}`, `Event ${i}`));
    open('/admin/events?pageSize=100', { [list({ pageSize: '100' })]: ok(pageOf(many, { pageSize: 100, total: 51 })) });
    await screen.findByText('Event 0');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    expect(screen.getByRole('button', { name: t('admin.events.bulk.cancel') })).toBeDisabled();
    expect(screen.getByText(t('admin.bulk.tooMany', { max: 50 }))).toBeInTheDocument();
  });

  it('happy: Export CSV sends the filters and lang = the UI language', async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const exp = `GET /api/admin/events/export.csv?${qs({ status: 'past', lang: 'en' })}`;
    const api = open('/admin/events?status=past', { [list({ status: 'past' })]: ok(pageOf([STAND])), [exp]: { status: 200, body: '#END,1', headers: { 'Content-Type': 'text/csv' } } });
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(keys(api)).toContain(exp);
  });

  it('negative: export 413 tells to narrow the filter', async () => {
    open('/admin/events', { [`GET /api/admin/events/export.csv?${qs({ lang: 'en' })}`]: fail(413, 'EXPORT_TOO_LARGE') });
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    expect(await screen.findByText(`${t('errors.EXPORT_TOO_LARGE')} ${t('admin.exportNarrow')}`)).toBeInTheDocument();
  });

  it('happy: "New event" opens the create drawer', async () => {
    open();
    await screen.findByText('Standup');
    fireEvent.click(screen.getByRole('button', { name: t('admin.events.new') }));
    expect(screen.getByRole('dialog', { name: t('admin.events.drawer.titleCreate') })).toBeInTheDocument();
  });

  it('happy: /admin/events/:id opens the drawer for that event; closing keeps the filters', async () => {
    setLanguage('en');
    renderAdmin(<EventsPage />, {
      path: '/admin/events/e1?status=upcoming',
      route: '/admin/events/:id',
      routes: {
        [list({ status: 'upcoming' })]: ok(pageOf([STAND])),
        'GET /api/admin/events/e1': ok({ ...STAND, version: 2, detailsVersion: 3, started: false, organizerId: 'o1' }),
        [`GET /api/admin/events/e1/registrations?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
        [`GET /api/admin/events/e1/promotions?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
      },
    });
    const drawer = await screen.findByRole('dialog', { name: t('admin.events.drawer.titleEdit') });
    expect(await within(drawer).findByLabelText(t('admin.events.drawer.title'))).toHaveValue('Standup');
    fireEvent.click(within(drawer).getByRole('button', { name: t('admin.drawer.close') }));
    expect(where()).toBe('/admin/events?status=upcoming');
  });
});
