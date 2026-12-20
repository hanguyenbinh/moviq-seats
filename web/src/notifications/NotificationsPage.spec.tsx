import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { formatDateTime } from '../i18n/format';
import { NotificationsBell } from './NotificationsBell';
import { NotificationsPage } from './NotificationsPage';
import { callsTo, item, list, mount, STARTS_AT } from './test-utils';

const NOTIFICATIONS = 'GET /api/notifications';
const READ = 'POST /api/notifications/read';
const when = (lang: string) => formatDateTime(STARTS_AT, lang);

/** T107: the notifications page (US7, FR-020, FR-043; R§8, R§14). */
describe('NotificationsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('happy: loading first, then every kind rendered from message key + params in the reader language', async () => {
    mount(<NotificationsPage />, {
      [NOTIFICATIONS]: {
        status: 200,
        body: list(
          [
            item({ id: 'n3', kind: 'PROMOTED', messageKey: 'notifications.promoted' }),
            item({ id: 'n2', kind: 'WAITLISTED', messageKey: 'notifications.waitlisted', params: { eventTitle: 'Meetup', position: 3 } }),
            item({ id: 'n1' }),
            item({ id: 'n4', kind: 'REMOVED_BY_ADMIN', messageKey: 'notifications.removedByAdmin', params: { eventTitle: 'Meetup' } }),
            item({ id: 'n5', kind: 'EVENT_CANCELLED', messageKey: 'notifications.eventCancelled' }),
          ],
          5,
        ),
      },
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent(`You were promoted: you now have a seat at “Meetup” on ${when('en')}.`);
    expect(rows[1]).toHaveTextContent('You are on the waitlist for “Meetup”, position 3.');
    expect(rows[2]).toHaveTextContent(`You are confirmed for “Meetup” on ${when('en')}.`);
    expect(rows[3]).toHaveTextContent('An administrator removed you from “Meetup”.');
    expect(rows[4]).toHaveTextContent(`“Meetup” on ${when('en')} was cancelled.`);
    expect(within(rows[0]).getByText(formatDateTime('2026-12-19T10:00:00.000Z', 'en'))).toBeInTheDocument();
  });

  it('happy (FR-043): switching the language re-renders the stored message in Vietnamese without a new request', async () => {
    const api = mount(<NotificationsPage />, { [NOTIFICATIONS]: { status: 200, body: list([item()], 1) } });
    expect(await screen.findByText(`You are confirmed for “Meetup” on ${when('en')}.`)).toBeInTheDocument();
    const calls = callsTo(api, NOTIFICATIONS).length;
    act(() => setLanguage('vi'));
    expect(await screen.findByText(`Bạn đã được xác nhận tham dự “Meetup” vào ${when('vi')}.`)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Thông báo' })).toBeInTheDocument();
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(calls);
  });

  it('edge: unread rows have a "Mark as read" button, read rows do not', async () => {
    mount(<NotificationsPage />, {
      [NOTIFICATIONS]: { status: 200, body: list([item({ id: 'n2' }), item({ id: 'n1', readAt: '2026-12-19T11:00:00.000Z' })], 1) },
    });
    const rows = await screen.findAllByRole('listitem');
    expect(within(rows[0]).getByRole('button', { name: 'Mark as read' })).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button')).toBeNull();
  });

  it('happy: mark one read → POST {ids:[id]}, the row loses its button, the list is reloaded and the bell count follows', async () => {
    let read = false;
    const api = mount(
      <>
        <NotificationsBell />
        <NotificationsPage />
      </>,
      {
        [NOTIFICATIONS]: () =>
          read
            ? { status: 200, body: list([item({ id: 'n2' }), item({ id: 'n1', readAt: '2026-12-20T09:00:00.000Z' })], 1), headers: { ETag: '"b"' } }
            : { status: 200, body: list([item({ id: 'n2' }), item({ id: 'n1' })], 2), headers: { ETag: '"a"' } },
        [READ]: () => {
          read = true;
          return { status: 204 };
        },
      },
    );
    expect(await screen.findByRole('link', { name: 'Notifications, 2 unread' })).toBeInTheDocument();
    const rows = await screen.findAllByRole('listitem');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Mark as read' }));
    expect(await screen.findByRole('link', { name: 'Notifications, 1 unread' })).toBeInTheDocument();
    expect(callsTo(api, READ)[0].body).toEqual({ ids: ['n1'] });
    expect(within(screen.getAllByRole('listitem')[1]).queryByRole('button', { name: 'Mark as read' })).toBeNull();
    const reload = callsTo(api, NOTIFICATIONS).at(-1)!;
    expect(api.headersOf(reload.i).get('If-None-Match')).toBeNull();
  });

  it('happy: "Mark all as read" → POST with an empty object (ids absent = all); hidden when nothing is unread', async () => {
    let read = false;
    const api = mount(<NotificationsPage />, {
      [NOTIFICATIONS]: () =>
        read
          ? { status: 200, body: list([item({ readAt: '2026-12-20T09:00:00.000Z' })], 0) }
          : { status: 200, body: list([item()], 1) },
      [READ]: () => {
        read = true;
        return { status: 204 };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    await vi.waitFor(() => expect(callsTo(api, READ)).toHaveLength(1));
    expect(callsTo(api, READ)[0].body).toEqual({});
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Mark as read' })).toBeNull();
  });

  it('negative: marking fails → translated alert, the row stays unread', async () => {
    mount(<NotificationsPage />, {
      [NOTIFICATIONS]: { status: 200, body: list([item()], 1) },
      [READ]: { status: 500, body: { code: 'INTERNAL' } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as read' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.INTERNAL'));
    expect(screen.getByRole('button', { name: 'Mark as read' })).toBeInTheDocument();
  });

  it('edge (R§12): cursor paging — "Load more" asks ?cursor=…, appends older rows, and disappears on the last page', async () => {
    const api = mount(<NotificationsPage />, {
      [NOTIFICATIONS]: { status: 200, body: list([item({ id: 'n2', params: { eventTitle: 'Second', startsAt: STARTS_AT } })], 2, 'c/1 2') },
      [`${NOTIFICATIONS}?cursor=${encodeURIComponent('c/1 2')}`]: {
        status: 200,
        body: list([item({ id: 'n1', params: { eventTitle: 'First', startsAt: STARTS_AT } })], 2, null),
      },
    });
    await screen.findByText(/“Second”/);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText(/“First”/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(callsTo(api, `${NOTIFICATIONS}?cursor=${encodeURIComponent('c/1 2')}`)).toHaveLength(1);
  });

  it('negative: "Load more" fails → translated alert and the loaded rows stay', async () => {
    mount(<NotificationsPage />, {
      [NOTIFICATIONS]: { status: 200, body: list([item()], 1, 'c1') },
      [`${NOTIFICATIONS}?cursor=c1`]: { status: 500, body: { code: 'INTERNAL' } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.INTERNAL'));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('edge: a poll with new rows keeps the pages already loaded (no duplicates); 304 keeps everything', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    mount(<NotificationsPage />, {
      [NOTIFICATIONS]: () =>
        ++n === 1
          ? { status: 200, body: list([item({ id: 'n2', params: { eventTitle: 'Second', startsAt: STARTS_AT } })], 2, 'c1'), headers: { ETag: '"e1"' } }
          : n === 2
            ? { status: 304 }
            : {
                status: 200,
                body: list(
                  [
                    item({ id: 'n3', params: { eventTitle: 'Third', startsAt: STARTS_AT } }),
                    item({ id: 'n2', params: { eventTitle: 'Second', startsAt: STARTS_AT } }),
                  ],
                  3,
                  'c1',
                ),
                headers: { ETag: '"e2"' },
              },
      [`${NOTIFICATIONS}?cursor=c1`]: { status: 200, body: list([item({ id: 'n1', params: { eventTitle: 'First', startsAt: STARTS_AT } })], 3, null) },
    });
    await screen.findByText(/“Second”/);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText(/“First”/);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('“Third”');
    expect(rows[1]).toHaveTextContent('“Second”');
    expect(rows[2]).toHaveTextContent('“First”');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('edge: empty list → the empty text, no mark buttons', async () => {
    mount(<NotificationsPage />, { [NOTIFICATIONS]: { status: 200, body: list([], 0) } });
    expect(await screen.findByText('You have no notifications yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('negative: the first load fails → translated alert, no list', async () => {
    mount(<NotificationsPage />, { [NOTIFICATIONS]: { status: 500, body: { code: 'INTERNAL' } } });
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.INTERNAL'));
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('edge: a user who must change the password sees the loading text and no request is sent', async () => {
    const api = mount(
      <NotificationsPage />,
      { [NOTIFICATIONS]: { status: 403, body: { code: 'PASSWORD_CHANGE_REQUIRED' } } },
      { id: 'u1', name: 'Minh', email: 'm@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: true },
    );
    await vi.waitFor(() => expect(callsTo(api, 'GET /api/me')).toHaveLength(1));
    expect(await screen.findByRole('status')).toHaveTextContent('Loading…');
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(0);
  });
});
