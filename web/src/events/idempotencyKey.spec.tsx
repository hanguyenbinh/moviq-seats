import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequireAuth } from '../app/RequireAuth';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { CreateEventPage } from './CreateEventPage';
import { EventPage } from './EventPage';

const ID = '0190a6f0-0000-7000-8000-0000000000e1';
const me = { id: 'u1', name: 'Minh', email: 'minh@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };
const event = {
  id: ID, title: 'Meetup', startsAt: '2027-01-10T12:00:00.000Z', capacity: 10, seatsLeft: 6, confirmedCount: 4, waitlistCount: 0,
  status: 'SCHEDULED', started: false, organizerName: 'Lan', version: 3,
};
const KEY = /^[\x21-\x7e]{1,255}$/;
const real = globalThis.crypto;

/** Contexts without `crypto.randomUUID` (plain http, old browsers) or where it throws. */
const without = (mode: 'missing' | 'throws') =>
  vi.stubGlobal('crypto', {
    getRandomValues: real.getRandomValues.bind(real),
    ...(mode === 'throws' ? { randomUUID: () => { throw new Error('insecure context'); } } : {}),
  });

function eventPage(mine: unknown, routes: Record<string, FakeRoute>) {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({
    'GET /api/me': { status: 200, body: me },
    [`GET /api/events/${ID}`]: { status: 200, body: event },
    [`GET /api/events/${ID}/me`]: { status: 200, body: mine },
    [`GET /api/events/${ID}/attendees`]: { status: 200, body: { items: [], nextCursor: null } },
    [`GET /api/events/${ID}/waitlist`]: { status: 200, body: { items: [], nextCursor: null } },
    ...routes,
  });
  renderPage(<EventPage />, { path: `/events/${ID}`, route: '/events/:id', fetchFn: api.fetchFn });
  return api;
}
const sent = (api: ReturnType<typeof fakeApi>, key: string) => api.calls().map((c, i) => ({ ...c, i })).filter((c) => c.key === key);

/** C7: the key is created inside the try, with a fallback generator; the button never stays disabled. */
describe.each(['missing', 'throws'] as const)('Idempotency-Key without a working crypto.randomUUID (%s)', (mode) => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('negative: sign-up still sends a valid key and the button is enabled again', async () => {
    const POST = `POST /api/events/${ID}/registrations`;
    const api = eventPage({ status: null }, { [POST]: { status: 201, body: { status: 'CONFIRMED', version: 4 } }, [`GET /api/events/${ID}?minVersion=4`]: { status: 200, body: event } });
    const b = await screen.findByRole('button', { name: i18n.t('events.signUp.submit') });
    without(mode);
    fireEvent.click(b);
    expect(await screen.findByText(i18n.t('events.signUp.confirmed'))).toBeInTheDocument();
    expect(api.headersOf(sent(api, POST)[0].i).get('Idempotency-Key')).toMatch(KEY);
    expect(b).not.toBeDisabled();
  });

  it('negative: cancel still sends a valid key and the button is enabled again', async () => {
    const DEL = `DELETE /api/events/${ID}/registrations/me`;
    const api = eventPage({ status: 'CONFIRMED' }, { [DEL]: { status: 200, body: { cancelled: true, promotedName: null, version: 5 } }, [`GET /api/events/${ID}?minVersion=5`]: { status: 200, body: event } });
    const open = await screen.findByRole('button', { name: i18n.t('events.cancel.open') });
    without(mode);
    fireEvent.click(open);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('events.cancel.confirm') }));
    expect(await screen.findByText(i18n.t('events.cancel.done'))).toBeInTheDocument();
    expect(api.headersOf(sent(api, DEL)[0].i).get('Idempotency-Key')).toMatch(KEY);
    expect(open).not.toBeDisabled();
  });

  it('negative: create event still sends a valid key and the submit button is enabled again', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    const api = fakeApi({ 'GET /api/me': { status: 200, body: me }, 'POST /api/events': { status: 201, body: { id: 'new1' } } });
    renderPage(
      <RequireAuth>
        <CreateEventPage />
      </RequireAuth>,
      { path: '/events/new', route: '/events/new', fetchFn: api.fetchFn },
    );
    const d = new Date(Date.now() + 30 * 864e5);
    const p = (n: number) => String(n).padStart(2, '0');
    await userEvent.type(await screen.findByLabelText(i18n.t('events.create.title')), 'Party');
    fireEvent.change(screen.getByLabelText(i18n.t('events.create.startsAt')), { target: { value: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T19:00` } });
    await userEvent.type(screen.getByLabelText(i18n.t('events.create.capacity')), '5');
    without(mode);
    await userEvent.click(screen.getByRole('button', { name: i18n.t('events.create.submit') }));
    expect((await screen.findByTestId('where')).textContent).toBe('/events/new1');
    expect(api.headersOf(sent(api, 'POST /api/events')[0].i).get('Idempotency-Key')).toMatch(KEY);
  });
});
