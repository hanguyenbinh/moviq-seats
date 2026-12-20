import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppRoutes, type AppRoute } from '../app/Router';
import { ToastProvider } from '../components/Toast';
import { setLanguage } from '../i18n';
import { NotificationsPage } from '../notifications/NotificationsPage';
import { NotificationsProvider } from '../notifications/NotificationsProvider';
import { ME } from '../notifications/test-utils';
import { fakeApi, type FakeRoute } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import { AuthProvider, TOKEN_KEY, useAuth } from './AuthProvider';
import { LoginPage } from './LoginPage';

const account = { id: 'u1', name: 'Lan', email: 'lan@example.com', role: 'USER', preferredLocale: 'en' };

function Probe() {
  const { api } = useAuth();
  return (
    <button type="button" onClick={() => void api.request('GET', '/api/events').catch(() => undefined)}>
      go
    </button>
  );
}

function app(routes: Record<string, FakeRoute>, path: string, more: AppRoute[] = []) {
  localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': { status: 200, body: ME }, ...routes });
  render(
    <ToastProvider>
      <AuthProvider fetchFn={api.fetchFn}>
        <MemoryRouter initialEntries={[path]}>
          <NotificationsProvider>
          <AppRoutes
            extraRoutes={[
              { path: '/', element: <Probe /> },
              { path: '/account', element: <p>account form</p>, auth: 'user' },
              { path: '/events/new', element: <p>create form</p>, auth: 'user' },
              ...more,
            ]}
          />
          </NotificationsProvider>
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>,
  );
  return api;
}

/** C4: mustChangePassword is routed to /account (contracts/api.md:13-15, :36). */
describe('password change gate', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('happy: login with mustChangePassword goes to /account, not to returnTo', async () => {
    const api = fakeApi({ 'POST /api/auth/login': { status: 200, body: { token: 't', user: account, mustChangePassword: true } } });
    renderPage(<LoginPage />, { path: '/login?returnTo=%2Fevents%2Fnew', route: '/login', fetchFn: api.fetchFn });
    await userEvent.type(screen.getByLabelText('Email'), 'lan@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'password1');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/account');
  });

  it('happy: a signed-in user whose flag is already set is sent from any page to /account', async () => {
    app({ 'GET /api/me': { status: 200, body: { ...ME, mustChangePassword: true } } }, '/events/new');
    expect(await screen.findByText('account form')).toBeInTheDocument();
    expect(screen.queryByText('create form')).toBeNull();
  });

  it('edge: a 403 PASSWORD_CHANGE_REQUIRED on any call sends the user to /account', async () => {
    app({ 'GET /api/events': { status: 403, body: { code: 'PASSWORD_CHANGE_REQUIRED' } } }, '/');
    await userEvent.click(await screen.findByRole('button', { name: 'go' }));
    expect(await screen.findByText('account form')).toBeInTheDocument();
  });

  it('negative: a user without the flag is not redirected', async () => {
    app({}, '/events/new');
    expect(await screen.findByText('create form')).toBeInTheDocument();
  });

  it('negative: /notifications of a gated account redirects to /account instead of hanging on Loading…', async () => {
    app(
      { 'GET /api/me': { status: 200, body: { ...ME, mustChangePassword: true } } },
      '/notifications',
      [{ path: '/notifications', element: <NotificationsPage />, auth: 'user' }],
    );
    expect(await screen.findByText('account form')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).toBeNull();
  });
});
