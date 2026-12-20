import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { formatDateTime } from '../i18n/format';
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
const me = { id: 'u1', name: 'Minh', email: 'minh@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };

const page = (routes: Record<string, FakeRoute>, path = `/events/${ID}`) => {
  const api = fakeApi({
    [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [{ name: 'Ann' }, { name: 'Ben' }], nextCursor: null } },
    [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [{ name: 'Wen', position: 1 }], nextCursor: null } },
    ...routes,
  });
  renderPage(<EventPage />, { path, route: '/events/:id', fetchFn: api.fetchFn });
  return api;
};

/** T062: event page (US3; R§6, R§9, R§14, R§15). */
describe('EventPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('happy: loading first, then title, seats left, organizer, date in the chosen language, attendees and waitlist', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event() } });
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(await screen.findByRole('heading', { name: 'Meetup' })).toBeInTheDocument();
    expect(screen.getByText('6 seats left')).toBeInTheDocument();
    expect(screen.getByText('Organized by Lan')).toBeInTheDocument();
    expect(screen.getByText(formatDateTime('2027-01-10T12:00:00.000Z', 'en'))).toBeInTheDocument();
    expect(await screen.findByText('Ann')).toBeInTheDocument();
    expect(screen.getByText('Ben')).toBeInTheDocument();
    expect(screen.getByText('Wen')).toBeInTheDocument();
  });

  it('edge: one seat left uses the singular', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event({ seatsLeft: 1 }) } });
    expect(await screen.findByText('1 seat left')).toBeInTheDocument();
  });

  it('edge: the date and texts follow the chosen language (vi)', async () => {
    setLanguage('vi');
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event() } });
    expect(await screen.findByText(formatDateTime('2027-01-10T12:00:00.000Z', 'vi'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('events.page.seatsLeft', { count: 6 }))).toBeInTheDocument();
  });

  it('happy (US3.2): signed in and waitlisted → my status with the position', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    page({
      'GET /api/me': { status: 200, body: me },
      [`GET /api/events/${ID}`]: { status: 200, body: event() },
      [`GET /api/events/${ID}/me`]: { status: 200, body: { status: 'WAITLISTED', position: 2 } },
    });
    expect(await screen.findByText('You are on the waitlist, position 2.')).toBeInTheDocument();
  });

  it('happy: signed in with a seat → "You have a seat."; anonymous → no /me call', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    page({
      'GET /api/me': { status: 200, body: me },
      [`GET /api/events/${ID}`]: { status: 200, body: event() },
      [`GET /api/events/${ID}/me`]: { status: 200, body: { status: 'CONFIRMED' } },
    });
    expect(await screen.findByText('You have a seat.')).toBeInTheDocument();
  });

  it('negative: anonymous → the page loads without GET /events/:id/me', async () => {
    const api = page({ [`GET /api/events/${ID}`]: { status: 200, body: event() } });
    await screen.findByRole('heading', { name: 'Meetup' });
    expect(api.calls().map((c) => c.key)).not.toContain(`GET /api/events/${ID}/me`);
  });

  it('edge (US3.3): a cancelled event shows "Cancelled" and no Sign up button', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event({ status: 'CANCELLED' }) } });
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign up/i })).toBeNull();
  });

  it('edge: a started event says so', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event({ started: true }) } });
    expect(await screen.findByText('This event has started.')).toBeInTheDocument();
  });

  it('negative: 404 → not-found page', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 404, body: { code: 'NOT_FOUND' } } });
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
  });

  it('negative: a malformed id (server 400) → not-found page', async () => {
    page(
      {
        'GET /api/events/abc': {
          status: 400,
          body: { code: 'VALIDATION_FAILED', fields: [{ field: 'id', rule: 'uuid', params: {} }] },
        },
      },
      '/events/abc',
    );
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
  });

  it('negative: a server error → translated error message', async () => {
    page({ [`GET /api/events/${ID}`]: { status: 500, body: { code: 'INTERNAL' } } });
    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('errors.INTERNAL'));
  });

  it('edge: polls every 5 s with If-None-Match; 304 keeps the page, a new version replaces it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const api = page({
      [`GET /api/events/${ID}`]: () =>
        ++n === 1
          ? { status: 200, body: event() }
          : n === 2
            ? { status: 304 }
            : { status: 200, body: event({ seatsLeft: 5, confirmedCount: 5, version: 4 }) },
    });
    expect(await screen.findByText('6 seats left')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const eventCalls = () =>
      api
        .calls()
        .map((c, i) => ({ ...c, i }))
        .filter((c) => c.key === `GET /api/events/${ID}`);
    expect(eventCalls()).toHaveLength(2);
    expect(api.headersOf(eventCalls()[1].i).get('If-None-Match')).toBe('"3-open"');
    expect(screen.getByText('6 seats left')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await screen.findByText('5 seats left')).toBeInTheDocument();
    expect(api.headersOf(eventCalls()[2].i).get('If-None-Match')).toBe('"3-open"');
  });

  it('edge (coverage review): no attendees and no waitlist → the empty texts', async () => {
    page({
      [`GET /api/events/${ID}`]: { status: 200, body: event({ seatsLeft: 10, confirmedCount: 0, waitlistCount: 0 }) },
      [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [], nextCursor: null } },
      [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
    });
    expect(await screen.findByText(i18n.t('events.page.noAttendees'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('events.page.noWaitlist'))).toBeInTheDocument();
  });

  it('edge (coverage review): a started event polls with "<v>-started"; a failing poll keeps the last good page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const api = page({
      [`GET /api/events/${ID}`]: () => (++n === 1 ? { status: 200, body: event({ started: true }) } : { status: 500, body: { code: 'INTERNAL' } }),
    });
    expect(await screen.findByText('6 seats left')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    const calls = api
      .calls()
      .map((c, i) => ({ ...c, i }))
      .filter((c) => c.key === `GET /api/events/${ID}`);
    expect(calls).toHaveLength(2);
    expect(api.headersOf(calls[1].i).get('If-None-Match')).toBe('"3-started"');
    expect(screen.getByText('6 seats left')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('edge (coverage review): signed in, 304 on poll → /me is fetched again and a new status replaces the old one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.setItem(TOKEN_KEY, 'tok');
    let n = 0;
    let m = 0;
    page({
      'GET /api/me': { status: 200, body: me },
      [`GET /api/events/${ID}`]: () => (++n === 1 ? { status: 200, body: event() } : { status: 304 }),
      [`GET /api/events/${ID}/me`]: () =>
        ++m === 1 ? { status: 200, body: { status: 'WAITLISTED', position: 2 } } : { status: 200, body: { status: 'CONFIRMED' } },
    });
    expect(await screen.findByText(i18n.t('events.page.myWaitlisted', { position: 2 }))).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await screen.findByText(i18n.t('events.page.myConfirmed'))).toBeInTheDocument();
  });
});
