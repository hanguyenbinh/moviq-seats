import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { TOKEN_KEY } from './AuthProvider';
import { RegisterPage } from './RegisterPage';

async function fill(name: string, email: string, password: string) {
  if (name) await userEvent.type(screen.getByLabelText('Name'), name);
  if (email) await userEvent.type(screen.getByLabelText('Email'), email);
  if (password) await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

const created = {
  status: 201,
  body: { token: 'tok-new', user: { id: 'u1', name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: 'vi' } },
};

/** T045: register page (US1, FR-001; R§12 bounds checked in the browser too). */
describe('RegisterPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('validation: empty name, bad email, 7-byte password → a message under each; nothing is sent', async () => {
    const api = fakeApi({});
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    await userEvent.type(screen.getByLabelText('Password'), '1234567');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByText('Must be a valid email.')).toBeInTheDocument();
    expect(screen.getByText('Must be at least 8 characters.')).toBeInTheDocument();
    expect(api.calls()).toEqual([]);
  });

  it('validation: the password limit counts bytes — 73 bytes of Vietnamese letters is too long', async () => {
    const api = fakeApi({});
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', `${'ệ'.repeat(24)}a`);
    expect(await screen.findByText('Password is too long.')).toBeInTheDocument();
    expect(api.calls()).toEqual([]);
  });

  it('happy: sends the current language as locale, stores the token, goes to /', async () => {
    setLanguage('vi');
    const api = fakeApi({ 'POST /api/auth/register': created });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    // labels in vi: use the input names instead
    await userEvent.type(document.querySelector('input[name="name"]')!, 'Lan');
    await userEvent.type(document.querySelector('input[name="email"]')!, 'lan@example.com');
    await userEvent.type(document.querySelector('input[name="password"]')!, 'password1');
    await userEvent.click(document.querySelector('button[type="submit"]')!);
    expect((await screen.findByTestId('where')).textContent).toBe('/');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok-new');
    expect(api.calls()[0]).toEqual({
      key: 'POST /api/auth/register',
      body: { name: 'Lan', email: 'lan@example.com', password: 'password1', locale: 'vi' },
      auth: null,
    });
  });

  it('negative: EMAIL_TAKEN → translated message under the email field', async () => {
    const api = fakeApi({ 'POST /api/auth/register': { status: 409, body: { code: 'EMAIL_TAKEN' } } });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', 'password1');
    const msg = await screen.findByText('This email is already registered.');
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-describedby', msg.id);
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('negative: server VALIDATION_FAILED fields → translated messages under the inputs', async () => {
    const api = fakeApi({
      'POST /api/auth/register': {
        status: 400,
        body: { code: 'VALIDATION_FAILED', fields: [{ field: 'name', rule: 'maxLength', params: { max: 100 } }] },
      },
    });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', 'password1');
    expect(await screen.findByText('Must be at most 100 characters.')).toBeInTheDocument();
  });

  it('edge: returnTo is kept after registering', async () => {
    const api = fakeApi({ 'POST /api/auth/register': created });
    renderPage(<RegisterPage />, { path: '/register?returnTo=%2Fevents%2Fabc', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', 'password1');
    expect((await screen.findByTestId('where')).textContent).toBe('/events/abc');
  });

  it('validation (coverage review): a 101-char name and a 255-char email → maxLength messages; nothing is sent', async () => {
    const api = fakeApi({});
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'n'.repeat(101) } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: `${'e'.repeat(243)}@example.com` } });
    await userEvent.type(screen.getByLabelText('Password'), 'password-1');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Must be at most 100 characters.')).toBeInTheDocument();
    expect(screen.getByText('Must be at most 254 characters.')).toBeInTheDocument();
    expect(api.calls()).toEqual([]);
  });

  it('negative (coverage review): another server error → a form-level alert', async () => {
    const api = fakeApi({ 'POST /api/auth/register': { status: 429, body: { code: 'RATE_LIMITED', params: { retryAfter: 9 } } } });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', 'password-1');
    expect((await screen.findByRole('alert')).textContent).toBe('Too many requests. Try again in 9 seconds.');
  });

  it('validation (coverage review): empty email → required', async () => {
    const api = fakeApi({});
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', '', 'password-1');
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(api.calls()).toEqual([]);
  });

  it('negative (coverage review): 502 without a body → "unknown outcome" toast', async () => {
    const api = fakeApi({ 'POST /api/auth/register': { status: 502, body: {} } });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await fill('Lan', 'lan@example.com', 'password-1');
    expect((await screen.findByRole('status')).textContent).toContain(i18n.t('common.auth.unknownOutcome'));
  });

  it('edge (coverage review): a UI language outside en/vi (e.g. de) → locale "en" is sent', async () => {
    await i18n.changeLanguage('de');
    const api = fakeApi({ 'POST /api/auth/register': created });
    renderPage(<RegisterPage />, { path: '/register', route: '/register', fetchFn: api.fetchFn });
    await userEvent.type(document.querySelector('input[name="name"]')!, 'Lan');
    await userEvent.type(document.querySelector('input[name="email"]')!, 'lan@example.com');
    await userEvent.type(document.querySelector('input[name="password"]')!, 'password1');
    await userEvent.click(document.querySelector('button[type="submit"]')!);
    expect((await screen.findByTestId('where')).textContent).toBe('/');
    expect((api.calls()[0].body as { locale: string }).locale).toBe('en');
  });
});
