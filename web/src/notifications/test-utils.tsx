import { TOKEN_KEY } from '../auth/AuthProvider';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import type { ReactElement } from 'react';
import { NotificationsProvider } from './NotificationsProvider';

export const ME = { id: 'u1', name: 'Minh', email: 'minh@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };
export const STARTS_AT = '2027-01-10T12:00:00.000Z';

/** One notification row as `GET /notifications` returns it (contracts/api.md). */
export const item = (o: Record<string, unknown> = {}) => ({
  id: 'n1',
  kind: 'CONFIRMED',
  messageKey: 'notifications.confirmed',
  params: { eventTitle: 'Meetup', startsAt: STARTS_AT },
  occurredAt: '2026-12-19T10:00:00.000Z',
  readAt: null,
  ...o,
});

export const list = (items: unknown[], unread: number, nextCursor: string | null = null) => ({ items, unread, nextCursor });

/** Signed-in render of `element` inside the provider at `/notifications`; extra routes override the defaults. */
export function mount(element: ReactElement, routes: Record<string, FakeRoute>, me: Record<string, unknown> = ME) {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': { status: 200, body: me }, ...routes });
  renderPage(<NotificationsProvider>{element}</NotificationsProvider>, {
    path: '/notifications',
    route: '/notifications',
    fetchFn: api.fetchFn,
  });
  return api;
}

/** Indexes of the calls to `key`, to read their request headers with `api.headersOf(i)`. */
export const callsTo = (api: ReturnType<typeof fakeApi>, key: string) =>
  api
    .calls()
    .map((c, i) => ({ ...c, i }))
    .filter((c) => c.key === key);
