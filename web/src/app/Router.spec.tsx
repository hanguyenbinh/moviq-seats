import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from './Router';
import { SessionProvider } from './session';

/** T023: route table fallbacks (R§14). */
describe('AppRoutes', () => {
  it('negative: an unknown path shows the NotFound page inside the layout', () => {
    render(
      <SessionProvider value={{ user: null }}>
        <MemoryRouter initialEntries={['/no/such/page']}>
          <AppRoutes />
        </MemoryRouter>
      </SessionProvider>,
    );
    expect(screen.getByTestId('not-found-page')).toBeTruthy();
    expect(screen.getByTestId('language-switcher')).toBeTruthy();
  });

  it('happy: an extra route renders its element', () => {
    render(
      <SessionProvider value={{ user: null }}>
        <MemoryRouter initialEntries={['/hello']}>
          <AppRoutes extraRoutes={[{ path: '/hello', element: <div data-testid="hello" /> }]} />
        </MemoryRouter>
      </SessionProvider>,
    );
    expect(screen.getByTestId('hello')).toBeTruthy();
  });

  it('edge: an admin extra route shows Forbidden to a USER', () => {
    render(
      <SessionProvider value={{ user: { id: 'u', name: 'U', role: 'USER' } }}>
        <MemoryRouter initialEntries={['/admin/x']}>
          <AppRoutes extraRoutes={[{ path: '/admin/x', element: <div data-testid="adm" />, auth: 'admin' }]} />
        </MemoryRouter>
      </SessionProvider>,
    );
    expect(screen.queryByTestId('adm')).toBeNull();
    expect(screen.getByTestId('forbidden-page')).toBeTruthy();
  });

  it('happy (coverage review): an admin extra route renders its element for an ADMIN', () => {
    render(
      <SessionProvider value={{ user: { id: 'a', name: 'A', role: 'ADMIN' } }}>
        <MemoryRouter initialEntries={['/admin/x']}>
          <AppRoutes extraRoutes={[{ path: '/admin/x', element: <div data-testid="adm" />, auth: 'admin' }]} />
        </MemoryRouter>
      </SessionProvider>,
    );
    expect(screen.getByTestId('adm')).toBeTruthy();
  });
});
