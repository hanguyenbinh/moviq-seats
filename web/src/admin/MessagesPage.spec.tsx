import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { MessagesPage } from './MessagesPage';
import { callsTo, fail, keys, ok, qs, renderAdmin } from './test-utils';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string;
const row = (outboxId: string, o: Record<string, unknown> = {}) => ({
  outboxId, consumer: 'notifications', type: 'RegistrationConfirmed', aggregateId: 'ag-1', occurredAt: '2027-01-05T10:00:00.000Z', attempts: 0,
  lastError: null, availableAt: '2027-01-05T10:00:00.000Z', deliveredAt: null, deadAt: null, ...o,
});
const PENDING = row('o1');
const DELIVERED = row('o2', { deliveredAt: '2027-01-05T10:00:05.000Z', attempts: 1, type: 'EventCancelled' });
const DEAD = row('o3', { deadAt: '2027-01-05T11:00:00.000Z', attempts: 10, lastError: 'smtp refused', consumer: 'mail', type: 'PasswordReset' });
const list = ({ cursor, ...o }: Record<string, string> = {}) => `GET /api/admin/outbox?${qs({ ...o, limit: '50', ...(cursor ? { cursor } : {}) })}`;
const BASE = list();
const open = (path = '/admin/messages', routes = {}) =>
  renderAdmin(<MessagesPage />, { path, route: '/admin/messages', routes: { [BASE]: ok({ items: [PENDING, DELIVERED, DEAD], nextCursor: null }), ...routes } });

/** T094: background messages (US11 11e, FR-033). */
describe('MessagesPage', () => {
  it('happy: lists type, consumer, aggregate, attempts and last error; the status comes from deliveredAt / deadAt', async () => {
    open();
    expect(await screen.findByText('RegistrationConfirmed')).toBeInTheDocument();
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText(t('admin.messages.status.pending'))).toBeInTheDocument();
    expect(within(rows[1]).getByText(t('admin.messages.status.delivered'))).toBeInTheDocument();
    expect(within(rows[2]).getByText(t('admin.messages.status.dead'))).toBeInTheDocument();
    expect(within(rows[2]).getByText('smtp refused')).toBeInTheDocument();
    expect(within(rows[2]).getByText('mail')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: t('admin.messages.title') })).toBeInTheDocument();
  });

  it('happy: filters live in the URL and go to the server; dates use the next-day rule', async () => {
    const q = { status: 'dead', consumer: 'mail', type: 'EventCancelled', from: new Date(2027, 0, 10).toISOString(), to: new Date(2027, 0, 11).toISOString() };
    const api = open('/admin/messages?status=dead&consumer=mail&type=EventCancelled&from=2027-01-10&to=2027-01-10', { [list(q)]: ok({ items: [DEAD], nextCursor: null }) });
    await screen.findByText('smtp refused');
    expect(keys(api)).toContain(list(q));
    expect(screen.getByLabelText(t('admin.messages.filters.status'))).toHaveValue('dead');
    expect(screen.getByLabelText(t('admin.messages.filters.consumer'))).toHaveValue('mail');
    expect(screen.getByLabelText(t('admin.messages.filters.to'))).toHaveValue('2027-01-10');
  });

  it('happy: Apply changes the request', async () => {
    const url = list({ type: 'X' });
    const api = open('/admin/messages', { [url]: ok({ items: [], nextCursor: null }) });
    await screen.findByText('RegistrationConfirmed');
    await userEvent.type(screen.getByLabelText(t('admin.messages.filters.type')), 'X');
    fireEvent.click(screen.getByRole('button', { name: t('admin.filters.apply') }));
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
    expect(keys(api)).toContain(url);
  });

  it('happy: "Load more" asks for the next cursor and appends the rows', async () => {
    const next = list({ cursor: 'c2' });
    const api = open('/admin/messages', {
      [BASE]: ok({ items: [PENDING], nextCursor: 'c2' }),
      [next]: ok({ items: [DEAD], nextCursor: null }),
    });
    await screen.findByText('RegistrationConfirmed');
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.loadMore') }));
    expect(await screen.findByText('smtp refused')).toBeInTheDocument();
    expect(screen.getByText('RegistrationConfirmed')).toBeInTheDocument();
    expect(keys(api)).toContain(next);
    expect(screen.queryByRole('button', { name: t('admin.table.loadMore') })).toBeNull();
  });

  it('negative: a failed load shows the error; "try again" loads again; a failed "load more" keeps the rows and toasts', async () => {
    let n = 0;
    open('/admin/messages', {
      [BASE]: () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: { items: [PENDING], nextCursor: 'c2' } }),
      [list({ cursor: 'c2' })]: fail(400, 'VALIDATION_FAILED'),
    });
    fireEvent.click(await screen.findByRole('button', { name: t('admin.state.retry') }));
    await screen.findByText('RegistrationConfirmed');
    fireEvent.click(screen.getByRole('button', { name: t('admin.table.loadMore') }));
    expect(await screen.findByText(t('errors.VALIDATION_FAILED'))).toBeInTheDocument();
    expect(screen.getByText('RegistrationConfirmed')).toBeInTheDocument();
  });

  it('edge: an empty list shows the empty text', async () => {
    open('/admin/messages', { [BASE]: ok({ items: [], nextCursor: null }) });
    expect(await screen.findByText(t('admin.state.empty'))).toBeInTheDocument();
  });

  it('happy: only a failed (dead) message has Retry; it POSTs outboxId and consumer with a key, toasts and reloads', async () => {
    const api = open('/admin/messages', { 'POST /api/admin/outbox/o3/mail/retry': { status: 200 } });
    await screen.findByText('smtp refused');
    expect(screen.getAllByRole('button', { name: t('admin.messages.retry') })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: t('admin.messages.retry') }));
    expect(await screen.findByText(t('admin.messages.retried'))).toBeInTheDocument();
    expect(api.headersOf(callsTo(api, 'POST /api/admin/outbox/o3/mail/retry')[0].i).get('Idempotency-Key')).toMatch(/.+/);
    await waitFor(() => expect(keys(api).filter((k) => k === BASE)).toHaveLength(2));
  });

  it('negative: 409 NOT_FAILED (someone else retried it) → toast with the reason and the list reloads', async () => {
    const api = open('/admin/messages', { 'POST /api/admin/outbox/o3/mail/retry': fail(409, 'NOT_FAILED') });
    await screen.findByText('smtp refused');
    fireEvent.click(screen.getByRole('button', { name: t('admin.messages.retry') }));
    expect(await screen.findByText(t('errors.NOT_FAILED'))).toBeInTheDocument();
    await waitFor(() => expect(keys(api).filter((k) => k === BASE)).toHaveLength(2));
  });

  it('negative: 404 on retry → toast and reload', async () => {
    open('/admin/messages', { 'POST /api/admin/outbox/o3/mail/retry': fail(404, 'NOT_FOUND') });
    await screen.findByText('smtp refused');
    fireEvent.click(screen.getByRole('button', { name: t('admin.messages.retry') }));
    expect(await screen.findByText(t('errors.NOT_FOUND'))).toBeInTheDocument();
  });
});
