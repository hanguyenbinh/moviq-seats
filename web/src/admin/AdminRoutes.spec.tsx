import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/Router';
import { AuthProvider, TOKEN_KEY } from '../auth/AuthProvider';
import { ToastProvider } from '../components/Toast';
import i18n, { setLanguage } from '../i18n';
import { fakeApi } from '../test/fake-api';
import { adminRoute } from './adminRoute';
import { ME, ok } from './test-utils';

const t = (k: string) => i18n.t(k) as string;

function app(path: string, role: 'ADMIN' | 'USER' | null) {
  localStorage.clear();
  setLanguage('en');
  if (role) localStorage.setItem(TOKEN_KEY, 'tok');
  const api = fakeApi({ 'GET /api/me': ok({ ...ME, role }) });
  render(
    <ToastProvider>
      <AuthProvider fetchFn={api.fetchFn}>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes extraRoutes={[adminRoute, { path: '/login', element: <p data-testid="login" /> }]} />
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>,
  );
}

/** T094: the lazy `/admin/*` route, its guard and the sidebar layout (R§14, contracts §Web routes). */
describe('admin routes', () => {
  it.each([
    ['/admin', 'admin.dashboard.title'],
    ['/admin/users', 'admin.users.title'],
    ['/admin/events', 'admin.events.title'],
    ['/admin/messages', 'admin.messages.title'],
    ['/admin/audit', 'admin.audit.title'],
  ])('happy: %s loads its page lazily inside the admin layout', async (path, title) => {
    app(path, 'ADMIN');
    expect(await screen.findByRole('heading', { name: t(title) })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: t('admin.nav.label') })).toBeInTheDocument();
  });

  it('happy: /admin/users/:id and /admin/events/:id open their drawers', async () => {
    app('/admin/users/u1', 'ADMIN');
    expect(await screen.findByRole('dialog', { name: t('admin.users.drawer.titleEdit') })).toBeInTheDocument();
  });

  it('happy: /admin/events/:id opens the event drawer', async () => {
    app('/admin/events/e1', 'ADMIN');
    expect(await screen.findByRole('dialog', { name: t('admin.events.drawer.titleEdit') })).toBeInTheDocument();
  });

  it('happy: the sidebar links to the five sections and marks the current one', async () => {
    app('/admin/audit', 'ADMIN');
    const nav = await screen.findByRole('navigation', { name: t('admin.nav.label') });
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/admin', '/admin/users', '/admin/events', '/admin/messages', '/admin/audit']);
    expect(links.map((l) => l.textContent)).toEqual(['dashboard', 'users', 'events', 'messages', 'audit'].map((k) => t(`admin.nav.${k}`)));
    expect(within(nav).getByRole('link', { name: t('admin.nav.audit') })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: t('admin.nav.dashboard') })).not.toHaveAttribute('aria-current');
  });

  it('negative: an unknown path under /admin is the not-found page', async () => {
    app('/admin/nothing/here', 'ADMIN');
    expect(await screen.findByTestId('not-found-page')).toBeInTheDocument();
  });

  it('negative (US11.1): a USER sees the Forbidden page and the admin chunk is not shown', async () => {
    app('/admin/users', 'USER');
    expect(await screen.findByTestId('forbidden-page')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: t('admin.nav.label') })).toBeNull();
  });

  it('negative (US11.1): a logged-out visitor is sent to log in', async () => {
    app('/admin', null);
    expect(await screen.findByTestId('login')).toBeInTheDocument();
  });
});
