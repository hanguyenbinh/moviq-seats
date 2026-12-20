import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthProvider, TOKEN_KEY } from '../auth/AuthProvider';
import { fakeApi } from '../test/fake-api';
import { Layout } from './Layout';
import { SessionProvider, type SessionUser } from './session';

const renderAs = (user: SessionUser | null) =>
  render(
    <SessionProvider value={{ user }}>
      <MemoryRouter>
        <Layout />
      </MemoryRouter>
    </SessionProvider>,
  );

const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

/** C1: header navigation per role. */
describe('Layout navigation', () => {
  afterEach(() => localStorage.clear());

  it('happy: anonymous sees Sign in and Register links and nothing that needs an account', () => {
    renderAs(null);
    expect(href('Sign in')).toBe('/login');
    expect(href('Register')).toBe('/register');
    expect(screen.queryByRole('link', { name: 'Create event' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Account' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('happy: a USER sees Create event and Account, no Admin, no Sign in', () => {
    renderAs({ id: 'u', name: 'Alice', role: 'USER' });
    expect(href('Create event')).toBe('/events/new');
    expect(href('Account')).toBe('/account');
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('edge: an ADMIN also sees the Admin link', () => {
    renderAs({ id: 'a', name: 'Root', role: 'ADMIN' });
    expect(href('Admin')).toBe('/admin');
  });

  it('happy: Sign out clears the stored token and shows the anonymous links', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    const api = fakeApi({
      'GET /api/me': { status: 200, body: { id: 'u', name: 'Alice', email: 'a@x.io', role: 'USER', preferredLocale: 'en', mustChangePassword: false } },
    });
    render(
      <AuthProvider fetchFn={api.fetchFn}>
        <MemoryRouter>
          <SessionBridge />
        </MemoryRouter>
      </AuthProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(localStorage.getItem(TOKEN_KEY)).toBeNull());
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
  });
});

/** AuthProvider already feeds SessionProvider; the Layout reads it. */
function SessionBridge() {
  return <Layout />;
}
