import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { TOKEN_KEY } from '../auth/AuthProvider';
import i18n, { setLanguage } from '../i18n';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { AccountPage } from './AccountPage';

const me = { id: 'u1', name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: 'en', mustChangePassword: false };

const setup = (routes: Record<string, FakeRoute>) => {
  localStorage.setItem(TOKEN_KEY, 'tok-old');
  const api = fakeApi({ 'GET /api/me': { status: 200, body: me }, ...routes });
  renderPage(<AccountPage />, { path: '/account', route: '/account', fetchFn: api.fetchFn });
  return api;
};

async function change(current: string, next: string) {
  if (current) await userEvent.type(await screen.findByLabelText('Current password'), current);
  if (next) await userEvent.type(screen.getByLabelText('New password'), next);
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
}

/** T045: account page — password, language, log out everywhere (US1; R§10, R§15). */
describe('AccountPage', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy: shows the signed-in account', async () => {
    setup({});
    expect(await screen.findByText('lan@example.com')).toBeInTheDocument();
  });

  it('happy: password change keeps the user signed in with the new token', async () => {
    const api = setup({ 'POST /api/me/password': { status: 200, body: { token: 'tok-new' } } });
    await change('old-password', 'new-password');
    expect(await screen.findByText('Your password was changed.')).toBeInTheDocument();
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok-new');
    expect(api.calls().find((c) => c.key === 'POST /api/me/password')).toEqual({
      key: 'POST /api/me/password',
      body: { currentPassword: 'old-password', newPassword: 'new-password' },
      auth: 'Bearer tok-old',
    });
    expect(screen.queryByTestId('where')).toBeNull();
  });

  it('negative: INVALID_CURRENT_PASSWORD → message under the current-password field', async () => {
    setup({ 'POST /api/me/password': { status: 400, body: { code: 'INVALID_CURRENT_PASSWORD' } } });
    await change('wrong-password', 'new-password');
    const msg = await screen.findByText('Your current password is wrong.');
    expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-describedby', msg.id);
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok-old');
  });

  it('validation: a 7-byte new password → field error; nothing is sent', async () => {
    const api = setup({});
    await change('old-password', '1234567');
    expect(await screen.findByText('Must be at least 8 characters.')).toBeInTheDocument();
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/me']);
  });

  it('edge: TOO_MANY_ATTEMPTS → form error in minutes', async () => {
    setup({ 'POST /api/me/password': { status: 429, body: { code: 'TOO_MANY_ATTEMPTS', params: { retryAfter: 60 } } } });
    await change('wrong-password', 'new-password');
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 1 minute.');
  });

  it('happy: "Log out everywhere" revokes every token and signs this browser out', async () => {
    const api = setup({ 'POST /api/me/logout-all': { status: 204 } });
    await userEvent.click(await screen.findByRole('button', { name: 'Log out everywhere' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/login');
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(api.calls().find((c) => c.key === 'POST /api/me/logout-all')?.auth).toBe('Bearer tok-old');
  });

  it('happy: changing the language saves it with PATCH /me/preferences and switches the UI', async () => {
    const api = setup({ 'PATCH /api/me/preferences': { status: 200, body: { preferredLocale: 'vi', version: 2 } } });
    await userEvent.selectOptions(await screen.findByLabelText('Language'), 'vi');
    await waitFor(() => expect(i18n.language).toBe('vi'));
    expect(api.calls()).toContainEqual({ key: 'PATCH /api/me/preferences', body: { preferredLocale: 'vi' }, auth: 'Bearer tok-old' });
  });

  it('edge (coverage review): must_change_password → the notice is shown', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-old');
    const api = fakeApi({ 'GET /api/me': { status: 200, body: { ...me, mustChangePassword: true } } });
    renderPage(<AccountPage />, { path: '/account', route: '/account', fetchFn: api.fetchFn });
    expect(await screen.findByText(i18n.t('common.account.mustChange'))).toBeInTheDocument();
  });

  it('validation (coverage review): empty current password → required; nothing is sent', async () => {
    const api = setup({});
    await screen.findByLabelText('Current password');
    await change('', 'new-password');
    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/me']);
  });

  it('negative (coverage review): server VALIDATION_FAILED → message under the field', async () => {
    setup({
      'POST /api/me/password': {
        status: 400,
        body: { code: 'VALIDATION_FAILED', fields: [{ field: 'newPassword', rule: 'passwordBytes', params: { max: 72 } }] },
      },
    });
    await change('old-password', 'new-password');
    expect(await screen.findByText('Password is too long.')).toBeInTheDocument();
  });

  it('negative (coverage review): 502 without a body → "unknown outcome" toast', async () => {
    setup({ 'POST /api/me/password': { status: 502, body: {} } });
    await change('old-password', 'new-password');
    expect((await screen.findByRole('status')).textContent).toContain(i18n.t('common.auth.unknownOutcome'));
  });

  it('negative (coverage review): "Log out everywhere" fails → error toast, still on the page', async () => {
    setup({ 'POST /api/me/logout-all': { status: 503, body: { code: 'BUSY_RETRY' } } });
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('common.account.logoutEverywhere') }));
    expect((await screen.findByRole('status')).textContent).toContain(i18n.t('errors.BUSY_RETRY'));
    expect(screen.getByText('lan@example.com')).toBeInTheDocument();
  });
});
