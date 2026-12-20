import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n';
import { fakeApi, type FakeReply } from '../test/fake-api';
import { AuthProvider, TOKEN_KEY, useAuth } from './AuthProvider';

const ME = { id: 'u1', name: 'Minh', email: 'm@x.io', role: 'USER', preferredLocale: 'en', mustChangePassword: false };

function Who() {
  const { user } = useAuth();
  return <p>{user ? `hello ${user.name}` : 'anonymous'}</p>;
}

function boot(replies: FakeReply[]) {
  localStorage.setItem(TOKEN_KEY, 'tok');
  let i = 0;
  const api = fakeApi({ 'GET /api/me': () => replies[Math.min(i++, replies.length - 1)] });
  render(
    <AuthProvider fetchFn={api.fetchFn}>
      <Who />
    </AuthProvider>,
  );
  return api;
}

/** C9: only UNAUTHENTICATED (401) signs out at boot (contracts/api.md:33). */
describe('AuthProvider boot GET /me', () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage('en');
  });

  it('negative: a 500 keeps the token and shows a retryable error, not the anonymous app', async () => {
    boot([{ status: 500, body: { code: 'INTERNAL' } }, { status: 200, body: ME }]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok');
    expect(screen.queryByText('anonymous')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('hello Minh')).toBeInTheDocument();
  });

  it('negative: a network failure (fetch rejects) behaves the same', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok');
    let n = 0;
    const ok = fakeApi({ 'GET /api/me': { status: 200, body: ME } }).fetchFn;
    const fetchFn = (async (...a: Parameters<typeof fetch>) => {
      if (++n === 1) throw new TypeError('network');
      return ok(...a);
    }) as typeof fetch;
    render(
      <AuthProvider fetchFn={fetchFn}>
        <Who />
      </AuthProvider>,
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(localStorage.getItem(TOKEN_KEY)).toBe('tok');
  });

  it('happy: a 401 clears the token and shows the anonymous app', async () => {
    boot([{ status: 401, body: { code: 'UNAUTHENTICATED' } }]);
    expect(await screen.findByText('anonymous')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(TOKEN_KEY)).toBeNull());
  });
});
