import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { Layout } from './Layout';
import { SessionProvider, type SessionUser } from './session';

const renderAs = (user: SessionUser | null) =>
  render(
    <SessionProvider value={{ user }}>
      <MemoryRouter>
        <Layout>
          <p data-testid="content">content</p>
        </Layout>
      </MemoryRouter>
    </SessionProvider>,
  );

/** T023: one layout with the language switcher and the notifications bell slot on every page (R§14). */
describe('Layout', () => {
  it('happy: signed in — language switcher, bell and content', () => {
    renderAs({ id: 'u', name: 'Alice', role: 'USER' });
    expect(screen.getByTestId('language-switcher')).toBeTruthy();
    expect(screen.getByTestId('notifications-bell')).toBeTruthy();
    expect(screen.getByTestId('content')).toBeTruthy();
  });

  it('edge: anonymous — the language switcher is still there; the bell slot exists but is empty', () => {
    renderAs(null);
    expect(screen.getByTestId('language-switcher')).toBeTruthy();
    expect(screen.getByTestId('notifications-bell').childElementCount).toBe(0);
  });

  it('happy (coverage review): choosing Tiếng Việt in the switcher changes the language and remembers it', () => {
    renderAs(null);
    const select = screen.getByTestId('language-switcher');
    fireEvent.change(select, { target: { value: 'vi' } });
    expect(i18n.language).toBe('vi');
    expect(localStorage.getItem('seats.lang')).toBe('vi');
    setLanguage('en');
  });
});
