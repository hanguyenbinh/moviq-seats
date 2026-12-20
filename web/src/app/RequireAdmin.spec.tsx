import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { RequireAdmin } from './RequireAdmin';
import { SessionProvider, type SessionUser } from './session';

const renderAs = (user: SessionUser | null) =>
  render(
    <SessionProvider value={{ user }}>
      <MemoryRouter>
        <RequireAdmin>
          <div data-testid="admin">admin</div>
        </RequireAdmin>
      </MemoryRouter>
    </SessionProvider>,
  );

/** T023: RequireAdmin (R§14). */
describe('RequireAdmin', () => {
  it('negative: a USER sees the Forbidden page', () => {
    renderAs({ id: 'u', name: 'Bob', role: 'USER' });
    expect(screen.queryByTestId('admin')).toBeNull();
    expect(screen.getByTestId('forbidden-page')).toBeTruthy();
  });

  it('happy: an ADMIN sees the page', () => {
    renderAs({ id: 'a', name: 'Admin', role: 'ADMIN' });
    expect(screen.getByTestId('admin')).toBeTruthy();
  });
});
