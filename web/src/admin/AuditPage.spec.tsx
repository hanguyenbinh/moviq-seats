import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { AuditPage } from './AuditPage';
import { fail, keys, ok, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const item = (id: string, o: Record<string, unknown> = {}) => ({
  id, actorId: 'a1', actorName: 'Root', action: 'USER_UPDATED', targetType: 'USER', targetId: 'u1',
  before: { name: '<redacted>', role: 'USER' }, after: { name: '<redacted>', role: 'ADMIN' }, requestId: 'req-1', createdAt: '2027-01-05T10:00:00.000Z', ...o,
});
const list = ({ cursor, ...o }: Record<string, string> = {}) => `GET /api/admin/audit?${qs({ ...o, limit: '50', ...(cursor ? { cursor } : {}) })}`;
const BASE = list();
const open = (path = '/admin/audit', routes = {}) =>
  renderAdmin(<AuditPage />, { path, route: '/admin/audit', routes: { [BASE]: ok({ items: [item('x1'), item('x2', { action: 'EXPORT', before: null, after: null, actorName: null })], nextCursor: null }), ...routes } });

/** T094: audit log (US11 11f, FR-034). */
describe('AuditPage', () => {
  it('happy: shows who, what, target, before → after (redacted values as stored), request id and time', async () => {
    open();
    expect(await screen.findAllByText('USER_UPDATED')).toHaveLength(1);
    const first = screen.getAllByRole('row')[1];
    expect(within(first).getByText('Root')).toBeInTheDocument();
    expect(within(first).getByText('USER u1')).toBeInTheDocument();
    expect(within(first).getByText('{"name":"<redacted>","role":"USER"}')).toBeInTheDocument();
    expect(within(first).getByText('{"name":"<redacted>","role":"ADMIN"}')).toBeInTheDocument();
    expect(within(first).getByText('req-1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t('admin.audit.title') })).toBeInTheDocument();
  });

  it('edge: a row without actor name or values (an export) shows the actor id and dashes', async () => {
    open();
    await screen.findByText('EXPORT');
    const second = screen.getAllByRole('row')[2];
    expect(within(second).getByText('a1')).toBeInTheDocument();
    expect(within(second).getAllByText('—')).toHaveLength(2);
  });

  it('happy: filters live in the URL; the date range sends next-day midnight as `to`', async () => {
    const q = { actorId: 'a1', action: 'EXPORT', targetType: 'USER', targetId: 'u1', from: new Date(2027, 0, 10).toISOString(), to: new Date(2027, 0, 11).toISOString() };
    const api = open(`/admin/audit?actorId=a1&action=EXPORT&targetType=USER&targetId=u1&from=2027-01-10&to=2027-01-10`, { [list(q)]: ok({ items: [item('x3')], nextCursor: null }) });
    await screen.findByText('USER_UPDATED');
    expect(keys(api)).toContain(list(q));
    expect(screen.getByLabelText(t('admin.audit.filters.actorId'))).toHaveValue('a1');
    expect(screen.getByLabelText(t('admin.audit.filters.from'))).toHaveValue('2027-01-10');
  });

  it('happy: Apply changes the request', async () => {
    const url = list({ action: 'LOGIN' });
    const api = open('/admin/audit', { [url]: ok({ items: [], nextCursor: null }) });
    await screen.findByText('EXPORT');
    await userEvent.type(screen.getByLabelText(t('admin.audit.filters.action')), 'LOGIN');
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('happy: "Load more" follows the cursor and appends', async () => {
    const next = list({ cursor: 'c2' });
    const api = open('/admin/audit', {
      [BASE]: ok({ items: [item('x1')], nextCursor: 'c2' }),
      [next]: ok({ items: [item('x9', { action: 'USER_DELETED' })], nextCursor: null }),
    });
    await screen.findByText('USER_UPDATED');
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.loadMore') }));
    expect(await screen.findByText('USER_DELETED')).toBeInTheDocument();
    expect(screen.getByText('USER_UPDATED')).toBeInTheDocument();
    expect(keys(api)).toContain(next);
  });

  it('negative: a failed load shows the error and retry; 400 on a bad filter shows its message', async () => {
    let n = 0;
    open('/admin/audit', { [BASE]: () => (++n === 1 ? { status: 400, body: { code: 'VALIDATION_FAILED' } } : { status: 200, body: { items: [item('x1')], nextCursor: null } }) });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('errors.VALIDATION_FAILED'));
    fireEvent.click(screen.getByRole('button', { name: t('admin.state.retry') }));
    expect(await screen.findByText('USER_UPDATED')).toBeInTheDocument();
  });

  it('negative: a failed "load more" keeps the rows and shows a toast', async () => {
    open('/admin/audit', {
      [BASE]: ok({ items: [item('x1')], nextCursor: 'c2' }),
      [list({ cursor: 'c2' })]: fail(500, 'INTERNAL'),
    });
    await screen.findByText('USER_UPDATED');
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.loadMore') }));
    expect(await screen.findByText(t('errors.INTERNAL'))).toBeInTheDocument();
    expect(screen.getByText('USER_UPDATED')).toBeInTheDocument();
  });

  it('edge: an empty log shows the empty text', async () => {
    open('/admin/audit', { [BASE]: ok({ items: [], nextCursor: null }) });
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
  });
});
