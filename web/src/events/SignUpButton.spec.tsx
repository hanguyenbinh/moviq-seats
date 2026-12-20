import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { EventPage } from './EventPage';
import { SignUpButton } from './SignUpButton';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';
const POST = `POST /api/events/${ID}/registrations`;
const event = (o: Record<string, unknown> = {}) => ({
  id: ID,
  title: 'Meetup',
  startsAt: '2027-01-10T12:00:00.000Z',
  capacity: 10,
  seatsLeft: 6,
  confirmedCount: 4,
  waitlistCount: 0,
  status: 'SCHEDULED',
  started: false,
  organizerName: 'Lan',
  version: 3,
  ...o,
});
const me = { id: 'u1', name: 'Minh', email: 'minh@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };

const page = (routes: Record<string, FakeRoute>, signedIn = true) => {
  if (signedIn) localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({
    'GET /api/me': { status: 200, body: me },
    [`GET /api/events/${ID}`]: { status: 200, body: event() },
    [`GET /api/events/${ID}/me`]: { status: 200, body: { status: null } },
    [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [], nextCursor: null } },
    [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
    ...routes,
  });
  renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
  return api;
};
const button = () => screen.findByRole('button', { name: i18n.t('events.signUp.submit') });
const posts = (api: ReturnType<typeof fakeApi>) => api.calls().map((c, i) => ({ ...c, i })).filter((c) => c.key === POST);

/** T070: sign-up form on the event page (US4; R§5, R§9 read-your-writes, R§14). */
describe('SignUpButton', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy (US4): my name and email are shown read-only from my account', async () => {
    page({});
    await button();
    const name = screen.getByLabelText(i18n.t('events.signUp.name'));
    const email = screen.getByLabelText(i18n.t('events.signUp.email'));
    expect(name).toHaveValue('Minh');
    expect(email).toHaveValue('minh@example.com');
    expect(name).toHaveAttribute('readonly');
    expect(email).toHaveAttribute('readonly');
  });

  it('happy (US4.1): click → POST with an Idempotency-Key; confirmed toast; the page refetches with ?minVersion=4', async () => {
    const api = page({
      [POST]: { status: 201, body: { status: 'CONFIRMED', version: 4 } },
      [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event({ seatsLeft: 5, confirmedCount: 5, version: 4 }) },
    });
    fireEvent.click(await button());
    expect(await screen.findByText(i18n.t('events.signUp.confirmed'))).toBeInTheDocument();
    await waitFor(() => expect(api.calls().map((c) => c.key)).toContain(`GET /api/events/${ID}?minVersion=4`));
    expect(api.headersOf(posts(api)[0].i).get('Idempotency-Key')).toMatch(/.+/);
    expect(await screen.findByText('5 seats left')).toBeInTheDocument();
  });

  it('happy (US4.2): waitlisted → toast with my position', async () => {
    page({
      [POST]: { status: 201, body: { status: 'WAITLISTED', position: 3, version: 4 } },
      [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event({ version: 4 }) },
    });
    fireEvent.click(await button());
    expect(await screen.findByText(i18n.t('events.signUp.waitlisted', { position: 3 }))).toBeInTheDocument();
  });

  it('edge: a double click sends one request (button disabled while it runs)', async () => {
    const api = page({
      [POST]: { status: 201, body: { status: 'CONFIRMED', version: 4 } },
      [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event({ version: 4 }) },
    });
    const b = await button();
    fireEvent.click(b);
    fireEvent.click(b);
    expect(b).toBeDisabled();
    await screen.findByText(i18n.t('events.signUp.confirmed'));
    expect(posts(api)).toHaveLength(1);
  });

  it('edge (US4.3): 200 alreadySignedUp → "You are already signed up." and the page refetches', async () => {
    const api = page({
      [POST]: { status: 200, body: { status: 'CONFIRMED', version: 3, alreadySignedUp: true } },
      [`GET /api/events/${ID}?minVersion=3`]: { status: 200, body: event() },
    });
    fireEvent.click(await button());
    expect(await screen.findByText(i18n.t('errors.ALREADY_SIGNED_UP'))).toBeInTheDocument();
    await waitFor(() => expect(api.calls().map((c) => c.key)).toContain(`GET /api/events/${ID}?minVersion=3`));
  });

  it('negative: 409 EVENT_STARTED → toast with the reason and a refetch; a new attempt uses a new key (definite answer)', async () => {
    const api = page({ [POST]: { status: 409, body: { code: 'EVENT_STARTED', params: {} } } });
    fireEvent.click(await button());
    expect(await screen.findByText(i18n.t('errors.EVENT_STARTED'))).toBeInTheDocument();
    await waitFor(() => expect(api.calls().filter((c) => c.key === `GET /api/events/${ID}`).length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.getByRole('button', { name: i18n.t('events.signUp.submit') })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: i18n.t('events.signUp.submit') }));
    await waitFor(() => expect(posts(api)).toHaveLength(2));
    const [a, b] = posts(api).map((p) => api.headersOf(p.i).get('Idempotency-Key'));
    expect(a).not.toBe(b);
  });

  it('edge: an unknown outcome (502) is retried automatically with the same Idempotency-Key (R§5, US8)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const api = page({
      [POST]: () => (++n === 1 ? { status: 502 } : { status: 201, body: { status: 'CONFIRMED', version: 4 } }),
      [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event({ version: 4 }) },
    });
    fireEvent.click(await button());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(await screen.findByText(i18n.t('events.signUp.confirmed'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('errors.UNKNOWN_OUTCOME'))).toBeNull();
    const [a, b] = posts(api).map((p) => api.headersOf(p.i).get('Idempotency-Key'));
    expect(posts(api)).toHaveLength(2);
    expect(a).toBeTruthy();
    expect(b).toBe(a);
  });

  it('edge (US8 page level): BUSY_RETRY twice then success → three POSTs, all with the same Idempotency-Key, one toast', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const api = page({
      [POST]: () => (++n < 3 ? { status: 503, body: { code: 'BUSY_RETRY' }, headers: { 'Retry-After': '1' } } : { status: 201, body: { status: 'CONFIRMED', version: 4 } }),
      [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event({ version: 4 }) },
    });
    fireEvent.click(await button());
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(await screen.findByText(i18n.t('events.signUp.confirmed'))).toBeInTheDocument();
    const used = posts(api).map((p) => api.headersOf(p.i).get('Idempotency-Key'));
    expect(used).toHaveLength(3);
    expect(new Set(used).size).toBe(1);
  });

  it('negative (US8 page level): retries run out → one toast after 4 POSTs with one key; the next click reuses that key', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const api = page({ [POST]: { status: 502 } });
    fireEvent.click(await button());
    expect(screen.queryByText(i18n.t('errors.UNKNOWN_OUTCOME'))).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(await screen.findByText(i18n.t('errors.UNKNOWN_OUTCOME'))).toBeInTheDocument();
    expect(posts(api)).toHaveLength(4);
    await waitFor(() => expect(screen.getByRole('button', { name: i18n.t('events.signUp.submit') })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: i18n.t('events.signUp.submit') }));
    await waitFor(() => expect(posts(api).length).toBeGreaterThanOrEqual(5));
    const used = posts(api).map((p) => api.headersOf(p.i).get('Idempotency-Key'));
    expect(new Set(used).size).toBe(1);
  });

  it('negative: rendered on its own while signed out → renders nothing', () => {
    const api = fakeApi({});
    renderPage(<SignUpButton eventId={ID} onChanged={() => undefined} />, { path: '/x', route: '/x', fetchFn: api.fetchFn });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('negative: no form when signed out, when I already have a spot, or when the event is started or cancelled', async () => {
    page({}, false);
    await screen.findByRole('heading', { name: 'Meetup' });
    expect(screen.queryByRole('button', { name: i18n.t('events.signUp.submit') })).toBeNull();
  });

  it.each([
    ['a spot', { [`GET /api/events/${ID}/me`]: { status: 200, body: { status: 'CONFIRMED' } } }],
    ['started', { [`GET /api/events/${ID}`]: { status: 200, body: event({ started: true }) } }],
    ['cancelled', { [`GET /api/events/${ID}`]: { status: 200, body: event({ status: 'CANCELLED' }) } }],
  ])('negative: signed in with %s → no form', async (_n, routes) => {
    page(routes as Record<string, FakeRoute>);
    await screen.findByRole('heading', { name: 'Meetup' });
    await waitFor(() => expect(screen.queryByRole('button', { name: i18n.t('events.signUp.submit') })).toBeNull());
  });
});
