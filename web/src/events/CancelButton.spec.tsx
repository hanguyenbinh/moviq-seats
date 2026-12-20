import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { CancelButton } from './CancelButton';
import { EventPage } from './EventPage';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';
const DEL = `DELETE /api/events/${ID}/registrations/me`;
const event = (o: Record<string, unknown> = {}) => ({
  id: ID, title: 'Meetup', startsAt: '2027-01-10T12:00:00.000Z', capacity: 1, seatsLeft: 0, confirmedCount: 1, waitlistCount: 1,
  status: 'SCHEDULED', started: false, organizerName: 'Lan', version: 3, ...o,
});
const me = { id: 'u1', name: 'Minh', email: 'minh@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };

const page = (routes: Record<string, FakeRoute>, mine: unknown = { status: 'CONFIRMED' }) => {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({
    'GET /api/me': { status: 200, body: me },
    [`GET /api/events/${ID}`]: { status: 200, body: event() },
    [`GET /api/events/${ID}/me`]: { status: 200, body: mine },
    [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [], nextCursor: null } },
    [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
    ...routes,
  });
  renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
  return api;
};
const openButton = () => screen.findByRole('button', { name: i18n.t('events.cancel.open') });
const dels = (api: ReturnType<typeof fakeApi>) => api.calls().map((c, i) => ({ ...c, i })).filter((c) => c.key === DEL);

/** T078: cancel my spot (US5; R§5, R§9, R§14). */
describe('CancelButton', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy: the confirm dialog names the event; "keep" closes it without a request', async () => {
    const api = page({});
    fireEvent.click(await openButton());
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(i18n.t('events.cancel.message', { title: 'Meetup' }))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('events.cancel.keep') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dels(api)).toHaveLength(0);
  });

  it('happy (US5.1): confirm → DELETE with an Idempotency-Key; toast names the promoted person; refetch with ?minVersion', async () => {
    const api = page({
      [DEL]: { status: 200, body: { cancelled: true, promotedName: 'Binh', version: 5 } },
      [`GET /api/events/${ID}?minVersion=5`]: { status: 200, body: event({ version: 5, waitlistCount: 0 }) },
    });
    fireEvent.click(await openButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('events.cancel.confirm') }));
    expect(await screen.findByText(i18n.t('events.cancel.donePromoted', { name: 'Binh' }))).toBeInTheDocument();
    expect(api.headersOf(dels(api)[0].i).get('Idempotency-Key')).toMatch(/.+/);
    await waitFor(() => expect(api.calls().map((c) => c.key)).toContain(`GET /api/events/${ID}?minVersion=5`));
  });

  it('happy (US5.2): nobody promoted → the plain "cancelled" toast', async () => {
    page(
      {
        [DEL]: { status: 200, body: { cancelled: true, promotedName: null, version: 5 } },
        [`GET /api/events/${ID}?minVersion=5`]: { status: 200, body: event({ version: 5 }) },
      },
      { status: 'WAITLISTED', position: 1 },
    );
    fireEvent.click(await openButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('events.cancel.confirm') }));
    expect(await screen.findByText(i18n.t('events.cancel.done'))).toBeInTheDocument();
  });

  it('negative: 404 NOT_SIGNED_UP → toast with the reason and a refetch', async () => {
    const api = page({ [DEL]: { status: 404, body: { code: 'NOT_SIGNED_UP', params: {} } } });
    fireEvent.click(await openButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('events.cancel.confirm') }));
    expect(await screen.findByText(i18n.t('errors.NOT_SIGNED_UP'))).toBeInTheDocument();
    await waitFor(() => expect(api.calls().filter((c) => c.key === `GET /api/events/${ID}`).length).toBeGreaterThanOrEqual(2));
  });

  it('edge: an unknown outcome is retried automatically with the same Idempotency-Key (R§5, US8)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    let n = 0;
    const api = page({
      [DEL]: () => (++n === 1 ? { status: 504 } : { status: 200, body: { cancelled: true, promotedName: null, version: 5 } }),
      [`GET /api/events/${ID}?minVersion=5`]: { status: 200, body: event({ version: 5 }) },
    });
    fireEvent.click(await openButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('events.cancel.confirm') }));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(await screen.findByText(i18n.t('events.cancel.done'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('errors.UNKNOWN_OUTCOME'))).toBeNull();
    expect(dels(api)).toHaveLength(2);
    const [a, b] = dels(api).map((d) => api.headersOf(d.i).get('Idempotency-Key'));
    expect(b).toBe(a);
  });

  it.each([
    ['no spot', { status: null }, {}],
    ['started', { status: 'CONFIRMED' }, { started: true }],
    ['cancelled event', { status: 'CONFIRMED' }, { status: 'CANCELLED' }],
  ])('negative: %s → no cancel button', async (_n, mine, ev) => {
    page({ [`GET /api/events/${ID}`]: { status: 200, body: event(ev) } }, mine);
    await screen.findByRole('heading', { name: 'Meetup' });
    expect(screen.queryByRole('button', { name: i18n.t('events.cancel.open') })).toBeNull();
  });

  it('negative: rendered on its own while signed out → renders nothing', () => {
    renderPage(<CancelButton eventId={ID} eventTitle="Meetup" onChanged={() => undefined} />, { path: '/x', route: '/x', fetchFn: fakeApi({}).fetchFn });
    expect(screen.queryByRole('button')).toBeNull();
  });
});
