import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { RequireAuth, safeReturnTo } from './RequireAuth';
import { SessionProvider, type SessionUser } from './session';

function LoginProbe() {
  const loc = useLocation();
  return <div data-testid="login">{loc.pathname + loc.search}</div>;
}

const renderAt = (path: string, user: SessionUser | null) =>
  render(
    <SessionProvider value={{ user }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<LoginProbe />} />
          <Route
            path="/events/new"
            element={
              <RequireAuth>
                <div data-testid="private">private</div>
              </RequireAuth>
            }
          />
        </Routes>
      </MemoryRouter>
    </SessionProvider>,
  );

/** T023: RequireAuth and the returnTo rule (R§14). */
describe('RequireAuth', () => {
  it('negative: anonymous → /login?returnTo=<path>', () => {
    renderAt('/events/new?x=1', null);
    expect(screen.queryByTestId('private')).toBeNull();
    expect(screen.getByTestId('login').textContent).toBe(`/login?returnTo=${encodeURIComponent('/events/new?x=1')}`);
  });

  it('happy: a signed-in user sees the page', () => {
    renderAt('/events/new', { id: 'u1', name: 'Alice', role: 'USER' });
    expect(screen.getByTestId('private')).toBeTruthy();
  });

  it.each(['/events/abc', '/admin/users?page=2', '/'])('happy: safeReturnTo keeps %s', (p) => {
    expect(safeReturnTo(p)).toBe(p);
  });

  it.each([
    '//evil.com',
    '/\\evil.com',
    '%2f%2fevil.com',
    'https://evil.com',
    '/login',
    '/register',
    '/login?returnTo=/x',
    '',
    null,
    undefined,
  ])('validation: safeReturnTo rejects %s → /', (p) => {
    expect(safeReturnTo(p as string | null | undefined)).toBe('/');
  });
});
