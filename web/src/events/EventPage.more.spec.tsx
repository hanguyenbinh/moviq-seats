import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { EventPage } from './EventPage';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';
const event = (o: Record<string, unknown> = {}) => ({
  id: ID,
  title: 'Meetup',
  startsAt: '2027-01-10T12:00:00.000Z',
  capacity: 10,
  seatsLeft: 6,
  confirmedCount: 4,
  waitlistCount: 1,
  status: 'SCHEDULED',
  started: false,
  organizerName: 'Lan',
  version: 3,
  ...o,
});
const me = (o: Record<string, unknown> = {}) => ({
  id: 'u1',
  name: 'Minh',
  email: 'minh@example.com',
  role: 'USER',
  preferredLocale: 'en',
  mustChangePassword: false,
  ...o,
});

const page = (routes: Record<string, FakeRoute>) => {
  const api = fakeApi({
    [`GET /api/events/${ID}`]: { status: 200, body: event() },
    [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [{ name: 'Ann' }], nextCursor: null } },
    [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
    ...routes,
  });
  renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
  return api;
};

beforeEach(() => {
  localStorage.clear();
  setLanguage('en');
});

/** C1: links on the event page. */
describe('EventPage links', () => {
  it('happy: an anonymous visitor sees "Sign in to register" linking to /login with returnTo', async () => {
    page({});
    const link = await screen.findByRole('link', { name: 'Sign in to register' });
    expect(link).toHaveAttribute('href', `/login?returnTo=${encodeURIComponent(`/events/${ID}`)}`);
  });

  it('negative: a signed-in user does not see the sign-in link', async () => {
    localStorage.setItem(TOKEN_KEY, 't');
    page({ 'GET /api/me': { status: 200, body: me() }, [`GET /api/events/${ID}/me`]: { status: 200, body: { status: null } } });
    await screen.findByRole('button', { name: 'Sign up' });
    expect(screen.queryByRole('link', { name: 'Sign in to register' })).toBeNull();
  });

  it('happy: the organizer sees a link to the manage page', async () => {
    localStorage.setItem(TOKEN_KEY, 't');
    page({ 'GET /api/me': { status: 200, body: me({ name: 'Lan' }) }, [`GET /api/events/${ID}/me`]: { status: 200, body: { status: null } } });
    expect(await screen.findByRole('link', { name: 'Manage event' })).toHaveAttribute('href', `/events/${ID}/manage`);
  });

  it('negative: another user does not see the manage link', async () => {
    localStorage.setItem(TOKEN_KEY, 't');
    page({ 'GET /api/me': { status: 200, body: me() }, [`GET /api/events/${ID}/me`]: { status: 200, body: { status: null } } });
    await screen.findByRole('button', { name: 'Sign up' });
    expect(screen.queryByRole('link', { name: 'Manage event' })).toBeNull();
  });
});

/** C2: attendees and waitlist beyond the first page. */
describe('EventPage load more', () => {
  it('happy: Load more appends the next attendees page by cursor; a double click sends one request', async () => {
    const api = page({
      [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [{ name: 'Ann' }], nextCursor: 'c1' } },
      [`GET /api/events/${ID}/attendees?cursor=c1`]: { status: 200, body: { items: [{ name: 'Bob' }], nextCursor: null } },
    });
    const btn = await screen.findByRole('button', { name: 'Load more attendees' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('Ann')).toBeInTheDocument();
    expect(api.calls().filter((c) => c.key.includes('cursor=c1'))).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more attendees' })).toBeNull());
  });

  it('happy: Load more for the waitlist appends rows, no duplicate by position', async () => {
    page({
      [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [{ name: 'W1', position: 1 }], nextCursor: 'w1' } },
      [`GET /api/events/${ID}/waitlist?cursor=w1`]: { status: 200, body: { items: [{ name: 'W1', position: 1 }, { name: 'W2', position: 2 }], nextCursor: null } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load more waitlist' }));
    expect(await screen.findByText('W2')).toBeInTheDocument();
    expect(screen.getAllByText('W1')).toHaveLength(1);
  });

  it('negative: a failed Load more keeps the rows and shows an error; the same button retries', async () => {
    let n = 0;
    page({
      [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [{ name: 'Ann' }], nextCursor: 'c1' } },
      [`GET /api/events/${ID}/attendees?cursor=c1`]: () =>
        ++n === 1 ? { status: 500, body: { code: 'INTERNAL' } } : { status: 200, body: { items: [{ name: 'Bob' }], nextCursor: null } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load more attendees' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Ann')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more attendees' }));
    expect(await screen.findByText('Bob')).toBeInTheDocument();
    await act(async () => undefined);
  });
});
