import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RequireAuth } from '../app/RequireAuth';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { CreateEventPage } from './CreateEventPage';

const me = { id: 'u1', name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };
/** A `datetime-local` value 30 days ahead (inside the 2-year limit of R§12, whatever day the tests run). */
const FUTURE = (() => {
  const d = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T19:00`;
})();

const setup = (routes: Record<string, FakeRoute> = {}) => {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': { status: 200, body: me }, ...routes });
  renderPage(
    <RequireAuth>
      <CreateEventPage />
    </RequireAuth>,
    { path: '/events/new', route: '/events/new', fetchFn: api.fetchFn },
  );
  return api;
};

async function fill(o: { title?: string; startsAt?: string; capacity?: string }) {
  const title = await screen.findByLabelText(i18n.t('events.create.title'));
  if (o.title) await userEvent.type(title, o.title);
  if (o.startsAt) fireEvent.change(screen.getByLabelText(i18n.t('events.create.startsAt')), { target: { value: o.startsAt } });
  if (o.capacity !== undefined) {
    const cap = screen.getByLabelText(i18n.t('events.create.capacity'));
    await userEvent.clear(cap);
    if (o.capacity) await userEvent.type(cap, o.capacity);
  }
  await userEvent.click(screen.getByRole('button', { name: i18n.t('events.create.submit') }));
}

/** T055: create-event page (US2, FR-005; R§12, R§14, R§15). */
describe('CreateEventPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('negative: anonymous /events/new → /login?returnTo=/events/new', async () => {
    const api = fakeApi({});
    renderPage(
      <RequireAuth>
        <CreateEventPage />
      </RequireAuth>,
      { path: '/events/new', route: '/events/new', fetchFn: api.fetchFn },
    );
    expect((await screen.findByTestId('where')).textContent).toBe(`/login?returnTo=${encodeURIComponent('/events/new')}`);
  });

  it('happy: sends title, start as ISO-8601 and capacity with an Idempotency-Key, then opens the event page', async () => {
    const api = setup({
      'POST /api/events': {
        status: 201,
        body: { id: 'e1', title: 'Meetup', startsAt: new Date(FUTURE).toISOString(), capacity: 50, status: 'SCHEDULED', version: 1 },
      },
    });
    await fill({ title: 'Meetup', startsAt: FUTURE, capacity: '50' });
    expect((await screen.findByTestId('where')).textContent).toBe('/events/e1');
    const i = api.calls().findIndex((c) => c.key === 'POST /api/events');
    expect(api.calls()[i]).toEqual({
      key: 'POST /api/events',
      body: { title: 'Meetup', startsAt: new Date(FUTURE).toISOString(), capacity: 50 },
      auth: 'Bearer tok',
    });
    expect(api.headersOf(i).get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('validation: empty title, past start, capacity 0 → a message under each; nothing is sent', async () => {
    const api = setup();
    await fill({ startsAt: '2020-01-01T10:00', capacity: '0' });
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByText('The start time must be in the future.')).toBeInTheDocument();
    expect(screen.getByText('Must be at least 1.')).toBeInTheDocument();
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/me']);
  });

  it('validation: capacity 1.5 and 100,001 → integer / max messages', async () => {
    setup();
    await fill({ title: 'Meetup', startsAt: FUTURE, capacity: '1.5' });
    expect(await screen.findByText('Must be a whole number.')).toBeInTheDocument();
    await fill({ capacity: '100001' });
    expect(await screen.findByText('Must be at most 100,000.')).toBeInTheDocument();
  });

  it('negative: server START_IN_PAST and VALIDATION_FAILED → under the right fields', async () => {
    let n = 0;
    setup({
      'POST /api/events': () =>
        ++n === 1
          ? { status: 400, body: { code: 'START_IN_PAST' } }
          : { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'title', rule: 'maxLength', params: { max: 200 } }] } },
    });
    await fill({ title: 'Meetup', startsAt: FUTURE, capacity: '5' });
    const start = await screen.findByText('The start time must be in the future.');
    expect(screen.getByLabelText('Starts at')).toHaveAttribute('aria-describedby', start.id);
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText('Must be at most 200 characters.')).toBeInTheDocument();
  });

  it('edge: field errors use the catalog of the chosen language (vi)', async () => {
    setLanguage('vi');
    setup();
    await fill({ startsAt: '2020-01-01T10:00', capacity: '0' });
    expect(await screen.findByText(i18n.t('validation.required'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('errors.START_IN_PAST'))).toBeInTheDocument();
    expect(screen.getByText(i18n.t('validation.min', { min: 1 }))).toBeInTheDocument();
    expect(i18n.t('events.create.submit')).not.toBe('Create event');
  });

  it('validation (coverage review): 201-char title, start beyond 730 days, empty capacity → maxLength / maxFuture / required', async () => {
    const api = setup();
    const title = await screen.findByLabelText('Title');
    fireEvent.change(title, { target: { value: 'x'.repeat(201) } });
    const far = new Date(Date.now() + 800 * 24 * 3600 * 1000);
    const p = (n: number) => String(n).padStart(2, '0');
    fireEvent.change(screen.getByLabelText('Starts at'), {
      target: { value: `${far.getFullYear()}-${p(far.getMonth() + 1)}-${p(far.getDate())}T10:00` },
    });
    fireEvent.change(screen.getByLabelText(i18n.t('events.create.capacity')), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));
    expect(await screen.findByText('Must be at most 200 characters.')).toBeInTheDocument();
    expect(screen.getByText('Must be within 730 days from now.')).toBeInTheDocument();
    expect(screen.getAllByText('This field is required.')).toHaveLength(1);
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/me']);
  });

  it('negative (coverage review): another server error → a form-level alert with its translated message', async () => {
    setup({ 'POST /api/events': { status: 429, body: { code: 'RATE_LIMITED', params: { retryAfter: 5 } } } });
    await fill({ title: 'Meetup', startsAt: FUTURE, capacity: '5' });
    expect((await screen.findByRole('alert')).textContent).toBe('Too many requests. Try again in 5 seconds.');
  });

  it('validation (coverage review): no start → required under Starts at', async () => {
    setup();
    await fill({ title: 'Meetup', capacity: '5' });
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
  });

  it('negative (coverage review): 502 without a body → "unknown outcome" toast; still on the form', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    setup({ 'POST /api/events': { status: 502, body: {} } });
    await fill({ title: 'Meetup', startsAt: FUTURE, capacity: '5' });
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect((await screen.findByRole('status')).textContent).toContain(i18n.t('events.create.unknownOutcome'));
    expect(screen.getByRole('button', { name: 'Create event' })).toBeInTheDocument();
  });
});
