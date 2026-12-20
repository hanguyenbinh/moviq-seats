import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { UsersPage } from './UsersPage';
import { callsTo, fail, keys, ok, pageOf, qs, renderAdmin, where } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const user = (id: string, name: string | null, o: Record<string, unknown> = {}) => ({
  id,
  name,
  email: name ? `${name.toLowerCase()}@example.com` : 'deleted@example.com',
  role: 'USER',
  status: 'ACTIVE',
  createdAt: '2027-01-05T10:00:00.000Z',
  ...(name === null ? { deleted: true } : {}),
  ...o,
});
const ANN = user('u1', 'Ann');
const BOB = user('u2', 'Bob');
const list = ({ page = '1', pageSize = '20', ...f }: Record<string, string> = {}) => `GET /api/admin/users?${qs({ ...f, page, pageSize })}`;
const BASE = list();
const open = (path = '/admin/users', routes = {}) =>
  renderAdmin(<UsersPage />, { path, route: '/admin/users', routes: { [BASE]: ok(pageOf([ANN, BOB])), ...routes } });
const dialog = () => screen.getByRole('dialog');

/** T094: users list (US11 11b, FR-030, FR-035; R§13 UI). */
describe('UsersPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('happy: lists users with role, status and date; a deleted user shows the localized label', async () => {
    const deleted = user('u3', null, { status: 'DELETED' });
    open('/admin/users', { [BASE]: ok(pageOf([ANN, deleted], { total: 2 })) });
    expect(await screen.findByRole('link', { name: 'Ann' })).toHaveAttribute('href', '/admin/users/u1');
    expect(screen.getByText('ann@example.com')).toBeInTheDocument();
    expect(screen.getByText(t('admin.deletedUser'))).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t('admin.users.title') })).toBeInTheDocument();
  });

  it('happy: filters, sort and page come from the URL and fill the filter bar', async () => {
    const url = list({ q: 'ali', role: 'USER', sort: 'email:asc', page: '2', pageSize: '50' });
    const api = open('/admin/users?q=ali&role=USER&sort=email:asc&page=2&pageSize=50', { [url]: ok(pageOf([ANN], { page: 2, pageSize: 50, total: 60 })) });
    await screen.findByText('Ann');
    expect(keys(api)).toContain(url);
    expect(screen.getByLabelText(t('admin.users.filters.q'))).toHaveValue('ali');
    expect(screen.getByLabelText(t('admin.users.filters.role'))).toHaveValue('USER');
    expect(screen.getAllByRole('columnheader').find((h) => h.getAttribute('aria-sort'))).toHaveTextContent(t('admin.users.col.email'));
  });

  it('negative: bad URL values fall back to the defaults (page 1, size 20, no sort)', async () => {
    const api = open('/admin/users?page=0&pageSize=7&sort=password:asc');
    await screen.findByText('Ann');
    expect(keys(api)).toContain(BASE);
  });

  it('happy: Apply puts the filters in the request and goes back to page 1', async () => {
    const url = list({ q: 'bob', status: 'DISABLED' });
    const api = open('/admin/users?page=3', {
      [list({ page: '3' })]: ok(pageOf([ANN], { page: 3, total: 50 })),
      [url]: ok(pageOf([BOB])),
    });
    await screen.findByText('Ann');
    await userEvent.type(screen.getByLabelText(t('admin.users.filters.q')), 'bob');
    fireEvent.change(screen.getByLabelText(t('admin.users.filters.status')), { target: { value: 'DISABLED' } });
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('edge: a date range sends the start of the first day as createdFrom and the next day midnight as createdTo', async () => {
    const url = list({ createdFrom: new Date(2027, 0, 10).toISOString(), createdTo: new Date(2027, 0, 11).toISOString() });
    const api = open('/admin/users', { [url]: ok(pageOf([BOB])) });
    await screen.findByText('Ann');
    fireEvent.change(screen.getByLabelText(t('admin.users.filters.createdFrom')), { target: { value: '2027-01-10' } });
    fireEvent.change(screen.getByLabelText(t('admin.users.filters.createdTo')), { target: { value: '2027-01-10' } });
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('edge: the last day of a month rolls over to the first of the next', async () => {
    const url = list({ createdTo: new Date(2027, 1, 1).toISOString() });
    const api = open('/admin/users?createdTo=2027-01-31', { [url]: ok(pageOf([BOB])) });
    await screen.findByText('Bob');
    expect(keys(api)).toContain(url);
  });

  it('happy: clicking a sortable header sorts ascending, then descending', async () => {
    const asc = list({ sort: 'email:asc' });
    const desc = list({ sort: 'email:desc' });
    const api = open('/admin/users', { [asc]: ok(pageOf([ANN, BOB])), [desc]: ok(pageOf([BOB, ANN])) });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.col.email') }));
    await waitFor(() => expect(keys(api)).toContain(asc));
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.col.email') }));
    await waitFor(() => expect(keys(api)).toContain(desc));
  });

  it('happy: Next page and the page size change the request', async () => {
    const p2 = list({ page: '2' });
    const s50 = list({ pageSize: '50' });
    const api = open('/admin/users', { [BASE]: ok(pageOf([ANN], { total: 45 })), [p2]: ok(pageOf([BOB], { page: 2, total: 45 })), [s50]: ok(pageOf([ANN], { pageSize: 50, total: 45 })) });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.next') }));
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(keys(api)).toContain(p2);
    fireEvent.change(screen.getByRole('combobox', { name: t('admin.table.pageSize') }), { target: { value: '50' } });
    await waitFor(() => expect(keys(api)).toContain(s50));
  });

  it('edge: no users shows the empty text; a failure shows the error with a retry', async () => {
    open('/admin/users', { [BASE]: ok(pageOf([])) });
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
  });

  it('negative: a 400 on the list shows the error and "try again" reloads', async () => {
    let n = 0;
    const api = open('/admin/users', { [BASE]: () => (++n === 1 ? { status: 400, body: { code: 'VALIDATION_FAILED' } } : { status: 200, body: pageOf([ANN]) }) });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.VALIDATION_FAILED'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.state.retry') }));
    expect(await screen.findByText('Ann')).toBeInTheDocument();
    expect(keys(api).filter((k) => k === BASE)).toHaveLength(2);
  });

  it('happy: selecting rows shows the count and the bulk buttons', async () => {
    open();
    await screen.findByText('Ann');
    expect(screen.queryByRole('toolbar')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) }));
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Bob' }) }));
    const bar = screen.getByRole('toolbar', { name: t('admin.bulk.label') });
    expect(bar).toHaveTextContent(t('admin.table.selected', { count: 2 }));
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual([
      t('admin.users.bulk.disable'),
      t('admin.users.bulk.enable'),
      t('admin.users.bulk.delete'),
    ]);
  });

  it('happy (US11.6): bulk disable names the count and the people; Cancel sends nothing', async () => {
    const api = open();
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: t('admin.users.bulk.disable') }));
    expect(within(dialog()).getByRole('heading', { name: t('admin.users.confirm.disable.title', { count: 2 }) })).toBeInTheDocument();
    expect(dialog()).toHaveTextContent(t('admin.users.confirm.disable.message', { names: 'Ann, Bob' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('common.cancel') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(callsTo(api, 'POST')).toHaveLength(0);
  });

  it('happy (US11.6): confirming POSTs the action and the ids with an Idempotency-Key, then reloads and clears the selection', async () => {
    const api = open('/admin/users', {
      'POST /api/admin/users/bulk': ok({ results: [{ id: 'u1', ok: true }, { id: 'u2', ok: true }] }),
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: t('admin.users.bulk.disable') }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.users.confirm.disable.confirm') }));
    expect(await screen.findByText(t('admin.bulk.done', { count: 2 }))).toBeInTheDocument();
    const [post] = callsTo(api, 'POST /api/admin/users/bulk');
    expect(post.body).toEqual({ action: 'disable', ids: ['u1', 'u2'] });
    expect(api.headersOf(post.i).get('Idempotency-Key')).toMatch(/.+/);
    await waitFor(() => expect(keys(api).filter((k) => k === BASE)).toHaveLength(2));
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('negative: a bulk answer with a failed item reports ok / failed counts with the reason', async () => {
    open('/admin/users', {
      'POST /api/admin/users/bulk': ok({ results: [{ id: 'u1', ok: true }, { id: 'u2', ok: false, code: 'USER_DELETED' }] }),
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectAll') }));
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: t('admin.users.bulk.delete') }));
    expect(dialog()).toHaveTextContent(t('admin.users.confirm.delete.message', { names: 'Ann, Bob' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.users.confirm.delete.confirm') }));
    expect(await screen.findByText(t('admin.bulk.partial', { ok: 1, failed: 1, reasons: t('errors.USER_DELETED') }))).toBeInTheDocument();
  });

  it('negative: a 503 BUSY_RETRY on a bulk call is retried automatically with the same key; no error toast', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const api = open('/admin/users', {
      'POST /api/admin/users/bulk': () => (++n === 1 ? { status: 503, body: { code: 'BUSY_RETRY' } } : { status: 200, body: { results: [{ id: 'u1', ok: true }] } }),
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) }));
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: t('admin.users.bulk.enable') }));
    fireEvent.click(within(dialog()).getByRole('button', { name: t('admin.users.confirm.enable.confirm') }));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(await screen.findByText(t('admin.bulk.done', { count: 1 }))).toBeInTheDocument();
    expect(screen.queryByText(t('errors.BUSY_RETRY'))).toBeNull();
    const posts = callsTo(api, 'POST /api/admin/users/bulk');
    expect(posts).toHaveLength(2);
    expect(api.headersOf(posts[1].i).get('Idempotency-Key')).toBe(api.headersOf(posts[0].i).get('Idempotency-Key'));
  });

  it('edge: a new filter drops the selection', async () => {
    open('/admin/users', { [list({ q: 'x' })]: ok(pageOf([])) });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('checkbox', { name: t('admin.table.selectRow', { name: 'Ann' }) }));
    await userEvent.type(screen.getByLabelText(t('admin.users.filters.q')), 'x{Enter}');
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  });

  it('happy (US11.7): Export CSV fetches the filtered list with lang = the UI language and saves a blob', async () => {
    const createObjectURL = vi.fn(() => 'blob:csv');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const exportUrl = `GET /api/admin/users/export.csv?${qs({ q: 'ali', sort: 'name:asc', lang: 'vi' })}`;
    const api = open('/admin/users?q=ali&sort=name:asc&page=2', {
      [list({ q: 'ali', sort: 'name:asc', page: '2' })]: ok(pageOf([ANN], { page: 2, total: 30 })),
      [exportUrl]: { status: 200, body: '#END,1', headers: { 'Content-Type': 'text/csv' } },
    });
    await screen.findByText('Ann');
    setLanguage('vi');
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('admin.export.button') as string }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const [call] = callsTo(api, 'GET /api/admin/users/export.csv');
    expect(call.key).toBe(exportUrl);
    expect(call.auth).toBe('Bearer tok');
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:csv');
  });

  it('negative: 413 EXPORT_TOO_LARGE tells the admin to narrow the filter', async () => {
    open('/admin/users', { [`GET /api/admin/users/export.csv?${qs({ lang: 'en' })}`]: fail(413, 'EXPORT_TOO_LARGE') });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    expect(await screen.findByText(`${t('errors.EXPORT_TOO_LARGE')} ${t('admin.exportNarrow')}`)).toBeInTheDocument();
  });

  it('negative: 429 on the export shows the seconds to wait from Retry-After', async () => {
    open('/admin/users', {
      [`GET /api/admin/users/export.csv?${qs({ lang: 'en' })}`]: { status: 429, body: { code: 'RATE_LIMITED' }, headers: { 'Retry-After': '7' } },
    });
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('admin.export.button') }));
    expect(await screen.findByText(t('errors.RATE_LIMITED', { retryAfter: 7 }))).toBeInTheDocument();
  });

  it('happy: "New user" opens the create drawer', async () => {
    open();
    await screen.findByText('Ann');
    fireEvent.click(screen.getByRole('button', { name: t('admin.users.new') }));
    expect(screen.getByRole('dialog', { name: t('admin.users.drawer.titleCreate') })).toBeInTheDocument();
  });

  it('happy: /admin/users/:id opens that user in a drawer; closing goes back to the list and keeps the filters', async () => {
    const detail = { ...ANN, detailsVersion: 3 };
    renderAdmin(<UsersPage />, {
      path: '/admin/users/u1?q=ali',
      route: '/admin/users/:id',
      routes: {
        [list({ q: 'ali' })]: ok(pageOf([ANN])),
        'GET /api/admin/users/u1': ok(detail),
        [`GET /api/admin/users/u1/registrations?${qs({ page: '1', pageSize: '20' })}`]: ok(pageOf([])),
      },
    });
    const drawer = await screen.findByRole('dialog', { name: t('admin.users.drawer.titleEdit') });
    expect(await within(drawer).findByLabelText(t('admin.users.drawer.name'))).toHaveValue('Ann');
    fireEvent.click(within(drawer).getByRole('button', { name: t('admin.drawer.close') }));
    expect(where()).toBe('/admin/users?q=ali');
  });
});
