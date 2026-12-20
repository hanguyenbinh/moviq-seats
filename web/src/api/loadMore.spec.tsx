import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuditPage } from '../admin/AuditPage';
import { ok, qs, renderAdmin } from '../admin/test-utils';
import { EventListPage } from '../events/EventListPage';
import i18n, { setLanguage } from '../i18n';
import { NotificationsPage } from '../notifications/NotificationsPage';
import { callsTo as notifCalls, item, list, mount } from '../notifications/test-utils';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';

const row = (id: string, title: string) => ({ id, title, startsAt: '2027-01-10T12:00:00.000Z', capacity: 10, seatsLeft: 6, organizerName: 'Lan' });

function events(routes: Record<string, FakeRoute>) {
  const api = fakeApi(routes);
  renderPage(<EventListPage />, { path: '/', route: '/', fetchFn: api.fetchFn });
  return api;
}

/** C6: "Load more" is guarded against double clicks, de-duplicated by id, and a failure keeps the loaded rows. */
describe('Load more: events list', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('negative: a double click sends one request and no row appears twice', async () => {
    const api = events({
      'GET /api/events': { status: 200, body: { items: [row('e1', 'One')], nextCursor: 'c1' } },
      'GET /api/events?cursor=c1': { status: 200, body: { items: [row('e1', 'One'), row('e2', 'Two')], nextCursor: null } },
    });
    const btn = await screen.findByRole('button', { name: 'Load more' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(await screen.findByText('Two')).toBeInTheDocument();
    expect(screen.getAllByText('One')).toHaveLength(1);
    expect(api.calls().filter((c) => c.key === 'GET /api/events?cursor=c1')).toHaveLength(1);
  });

  it('negative: a failed Load more keeps the rows, shows an error, and the button retries', async () => {
    let n = 0;
    events({
      'GET /api/events': { status: 200, body: { items: [row('e1', 'One')], nextCursor: 'c1' } },
      'GET /api/events?cursor=c1': () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: { items: [row('e2', 'Two')], nextCursor: null } }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.INTERNAL'));
    expect(screen.getByText('One')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Two')).toBeInTheDocument();
    expect(screen.getByText('One')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Load more: notifications', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('negative: a double click sends one request; an id already loaded is not repeated', async () => {
    const N = 'GET /api/notifications';
    const api = mount(<NotificationsPage />, {
      [N]: { status: 200, body: list([item({ id: 'n2', params: { eventTitle: 'Second', startsAt: '2027-01-10T12:00:00.000Z' } })], 2, 'c1') },
      [`${N}?cursor=c1`]: {
        status: 200,
        body: list([item({ id: 'n1', params: { eventTitle: 'First', startsAt: '2027-01-10T12:00:00.000Z' } }), item({ id: 'n0', params: { eventTitle: 'Zero', startsAt: '2027-01-10T12:00:00.000Z' } })], 2, 'c2'),
      },
      [`${N}?cursor=c2`]: { status: 200, body: list([item({ id: 'n0', params: { eventTitle: 'Zero', startsAt: '2027-01-10T12:00:00.000Z' } })], 2, null) },
    });
    await screen.findByText(/“Second”/);
    const btn = screen.getByRole('button', { name: 'Load more' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await screen.findByText(/“First”/);
    expect(notifCalls(api, `${N}?cursor=c1`)).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findAllByRole('listitem')).toHaveLength(3);
  });
});

describe('Load more: admin cursor list', () => {
  it('negative: a double click sends one request; a repeated id is not shown twice', async () => {
    const item = (id: string) => ({
      id, actorId: 'a1', actorName: 'Root', action: `ACT_${id}`, targetType: 'USER', targetId: 'u1', before: null, after: null, requestId: 'r', createdAt: '2027-01-05T10:00:00.000Z',
    });
    const url = (cursor?: string) => `GET /api/admin/audit?${qs({ limit: '50', ...(cursor ? { cursor } : {}) })}`;
    const api = renderAdmin(<AuditPage />, {
      path: '/admin/audit',
      route: '/admin/audit',
      routes: {
        [url()]: ok({ items: [item('x1')], nextCursor: 'c1' }),
        [url('c1')]: ok({ items: [item('x1'), item('x2')], nextCursor: null }),
      },
    });
    await screen.findByText('ACT_x1');
    const btn = screen.getByRole('button', { name: i18n.t('admin.table.loadMore') });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await screen.findByText('ACT_x2');
    expect(screen.getAllByText('ACT_x1')).toHaveLength(1);
    expect(api.calls().filter((c) => c.key === url('c1'))).toHaveLength(1);
  });
});
