import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { TOKEN_KEY } from './AuthProvider';
import { LoginPage } from './LoginPage';

const account = (preferredLocale: 'en' | 'vi' | null = 'en') => ({
  id: 'u1',
  name: 'Lan',
  email: 'lan@example.com',
  role: 'USER',
  preferredLocale,
});

const ok = (preferredLocale: 'en' | 'vi' | null = 'en') => ({
  status: 200,
  body: { token: 'tok-1', user: account(preferredLocale), mustChangePassword: false },
});

async function fill(email: string, password: string) {
  if (email) await userEvent.type(screen.getByLabelText('Email'), email);
  if (password) await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

/** T045: login page (US1; contracts/api.md §Error codes; R§14, R§15). */
describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('validation: empty fields → required under each input; nothing is sent', async () => {
    const api = fakeApi({});
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('', '');
    expect(await screen.findAllByText('This field is required.')).toHaveLength(2);
    expect(api.calls()).toEqual([]);
  });

  it('happy: success stores the token and goes to returnTo; no Authorization on /api/auth/login', async () => {
    const api = fakeApi({ 'POST /api/auth/login': ok() });
    renderPage(<LoginPage />, { path: `/login?returnTo=${encodeURIComponent('/events/new?x=1')}`, route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    expect((await screen.findByTestId('where')).textContent).toBe('/events/new?x=1');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok-1');
    expect(api.calls()[0]).toEqual({ key: 'POST /api/auth/login', body: { email: 'lan@example.com', password: 'password1' }, auth: null });
  });

  it('edge: an unsafe returnTo → /', async () => {
    const api = fakeApi({ 'POST /api/auth/login': ok() });
    renderPage(<LoginPage />, { path: '/login?returnTo=%2F%2Fevil.com', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    expect((await screen.findByTestId('where')).textContent).toBe('/');
  });

  it('negative: INVALID_CREDENTIALS → translated form error', async () => {
    const api = fakeApi({ 'POST /api/auth/login': { status: 401, body: { code: 'INVALID_CREDENTIALS' } } });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'wrong-pass');
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong email or password.');
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('negative: ACCOUNT_DISABLED → translated form error', async () => {
    const api = fakeApi({ 'POST /api/auth/login': { status: 403, body: { code: 'ACCOUNT_DISABLED' } } });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    expect((await screen.findByRole('alert')).textContent).toBe('This account is disabled.');
  });

  it('edge: TOO_MANY_ATTEMPTS → form error with Retry-After in minutes (rounded up)', async () => {
    const api = fakeApi({
      'POST /api/auth/login': { status: 429, body: { code: 'TOO_MANY_ATTEMPTS', params: { retryAfter: 541 } }, headers: { 'Retry-After': '541' } },
    });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 10 minutes.');
  });

  it('edge: the server error is shown in the chosen language', async () => {
    setLanguage('vi');
    const api = fakeApi({ 'POST /api/auth/login': { status: 401, body: { code: 'INVALID_CREDENTIALS' } } });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await userEvent.type(screen.getByLabelText(i18n.t('common.auth.email')), 'lan@example.com');
    await userEvent.type(screen.getByLabelText(i18n.t('common.auth.password')), 'wrong-pass');
    await userEvent.click(screen.getByRole('button', { name: i18n.t('common.signIn') }));
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('errors.INVALID_CREDENTIALS'));
  });

  it('edge (R§15): account language null → the current choice is saved once with PATCH /me/preferences', async () => {
    const api = fakeApi({ 'POST /api/auth/login': ok(null), 'PATCH /api/me/preferences': { status: 200, body: { preferredLocale: 'en', version: 2 } } });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    await screen.findByTestId('where');
    await waitFor(() =>
      expect(api.calls()).toContainEqual({ key: 'PATCH /api/me/preferences', body: { preferredLocale: 'en' }, auth: 'Bearer tok-1' }),
    );
  });

  it('edge (R§15): account language set → the UI switches to it and nothing is saved', async () => {
    const api = fakeApi({ 'POST /api/auth/login': ok('vi') });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password1');
    await screen.findByTestId('where');
    expect(i18n.language).toBe('vi');
    expect(api.calls().map((c) => c.key)).toEqual(['POST /api/auth/login']);
  });
});

describe('AuthProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('edge: a stored token → children wait for GET /me, so a reload stays signed in', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-stored');
    let answer!: (r: { status: number; body: unknown }) => void;
    const api = fakeApi({});
    const pending = new Promise<{ status: number; body: unknown }>((r) => (answer = r));
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/me') {
        const r = await pending;
        return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
      }
      return api.fetchFn(input, init);
    }) as typeof fetch;
    renderPage(<div data-testid="page">page</div>, { path: '/x', route: '/x', fetchFn });
    expect(screen.queryByTestId('page')).toBeNull();
    answer({ status: 200, body: { id: 'u1', name: 'Lan', email: 'l@x.co', role: 'USER', preferredLocale: 'en', mustChangePassword: false } });
    expect(await screen.findByTestId('page')).toBeInTheDocument();
  });

  it('negative: a stored token answered 401 → signed out, token removed', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-revoked');
    const api = fakeApi({ 'GET /api/me': { status: 401, body: { code: 'UNAUTHENTICATED' } } });
    renderPage(<div data-testid="page">page</div>, { path: '/x', route: '/x', fetchFn: api.fetchFn });
    expect(await screen.findByTestId('page')).toBeInTheDocument();
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('negative (coverage review): server VALIDATION_FAILED → message under the email field', async () => {
    const api = fakeApi({
      'POST /api/auth/login': { status: 400, body: { code: 'VALIDATION_FAILED', fields: [{ field: 'email', rule: 'email' }] } },
    });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password-1');
    expect(await screen.findByText('Must be a valid email.')).toBeInTheDocument();
  });

  it('negative (coverage review): 504 without a body → "unknown outcome" toast, no token', async () => {
    const api = fakeApi({ 'POST /api/auth/login': { status: 504, body: {} } });
    renderPage(<LoginPage />, { path: '/login', route: '/login', fetchFn: api.fetchFn });
    await fill('lan@example.com', 'password-1');
    expect((await screen.findByRole('status')).textContent).toContain(i18n.t('common.auth.unknownOutcome'));
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});
