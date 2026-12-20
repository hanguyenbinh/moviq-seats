import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { renderPage } from '../test/render-auth';
import { fakeApi } from '../test/fake-api';
import { NotificationsBell } from './NotificationsBell';
import { NotificationsProvider } from './NotificationsProvider';
import { callsTo, ME, item, list, mount } from './test-utils';

const NOTIFICATIONS = 'GET /api/notifications';

/** T107: the bell (US7, FR-020; R§8, R§14). */
describe('NotificationsBell', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('happy: shows the unread count and links to /notifications', async () => {
    mount(<NotificationsBell />, { [NOTIFICATIONS]: { status: 200, body: list([item()], 2) } });
    const link = await screen.findByRole('link', { name: 'Notifications, 2 unread' });
    expect(link).toHaveAttribute('href', '/notifications');
    expect(link).toHaveTextContent('2');
  });

  it('edge: no unread → no badge, the link keeps its plain name', async () => {
    const api = mount(<NotificationsBell />, { [NOTIFICATIONS]: { status: 200, body: list([item({ readAt: '2026-12-19T11:00:00.000Z' })], 0) } });
    const link = await screen.findByRole('link', { name: 'Notifications' });
    await vi.waitFor(() => expect(callsTo(api, NOTIFICATIONS)).toHaveLength(1));
    expect(link.querySelector('.badge')).toBeNull();
  });

  it('edge: the label follows the language (vi)', async () => {
    setLanguage('vi');
    mount(<NotificationsBell />, { [NOTIFICATIONS]: { status: 200, body: list([item()], 3) } });
    expect(await screen.findByRole('link', { name: 'Thông báo, 3 chưa đọc' })).toBeInTheDocument();
    act(() => setLanguage('en'));
    expect(await screen.findByRole('link', { name: 'Notifications, 3 unread' })).toBeInTheDocument();
  });

  it('happy: polls every 15 s with the ETag of the last answer; 304 keeps the count, a new answer replaces it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const api = mount(<NotificationsBell />, {
      [NOTIFICATIONS]: () =>
        ++n === 1
          ? { status: 200, body: list([item()], 1), headers: { ETag: '"t1-n1-1"' } }
          : n === 2
            ? { status: 304 }
            : { status: 200, body: list([item({ id: 'n2' }), item()], 2), headers: { ETag: '"t2-n2-2"' } },
    });
    expect(await screen.findByRole('link', { name: 'Notifications, 1 unread' })).toBeInTheDocument();
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(1);
    expect(api.headersOf(callsTo(api, NOTIFICATIONS)[0].i).get('If-None-Match')).toBeNull();

    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(2);
    expect(api.headersOf(callsTo(api, NOTIFICATIONS)[1].i).get('If-None-Match')).toBe('"t1-n1-1"');
    expect(screen.getByRole('link', { name: 'Notifications, 1 unread' })).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await screen.findByRole('link', { name: 'Notifications, 2 unread' })).toBeInTheDocument();
    expect(api.headersOf(callsTo(api, NOTIFICATIONS)[2].i).get('If-None-Match')).toBe('"t1-n1-1"');
  });

  it('edge: a failing poll keeps the last count and shows no alert', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const api = mount(<NotificationsBell />, {
      [NOTIFICATIONS]: () => (++n === 1 ? { status: 200, body: list([item()], 4) } : { status: 500, body: { code: 'INTERNAL' } }),
    });
    expect(await screen.findByRole('link', { name: 'Notifications, 4 unread' })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Notifications, 4 unread' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('negative: the first load fails → the bell has no badge and no alert; the next poll can recover', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const api = mount(<NotificationsBell />, {
      [NOTIFICATIONS]: () => (++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: list([item()], 5) }),
    });
    expect(await screen.findByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    await vi.waitFor(() => expect(callsTo(api, NOTIFICATIONS)).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await screen.findByRole('link', { name: 'Notifications, 5 unread' })).toBeInTheDocument();
  });

  it('negative (gate): mustChangePassword → no call to /notifications, not even after several intervals', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mount(
      <NotificationsBell />,
      { [NOTIFICATIONS]: { status: 403, body: { code: 'PASSWORD_CHANGE_REQUIRED' } } },
      { ...ME, mustChangePassword: true },
    );
    await vi.waitFor(() => expect(callsTo(api, 'GET /api/me')).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(0);
  });

  it('edge: anonymous → no call to /notifications', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = fakeApi({});
    renderPage(
      <NotificationsProvider>
        <NotificationsBell />
      </NotificationsProvider>,
      { path: '/notifications', route: '/notifications', fetchFn: api.fetchFn },
    );
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(api.calls()).toHaveLength(0);
  });

  it('edge: unmounting stops the polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mount(<NotificationsBell />, { [NOTIFICATIONS]: { status: 200, body: list([item()], 1) } });
    await screen.findByRole('link', { name: 'Notifications, 1 unread' });
    const { cleanup } = await import('@testing-library/react');
    cleanup();
    const before = callsTo(api, NOTIFICATIONS).length;
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(callsTo(api, NOTIFICATIONS)).toHaveLength(before);
  });
});
