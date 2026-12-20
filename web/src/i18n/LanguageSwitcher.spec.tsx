import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOKEN_KEY, useAuth } from '../auth/AuthProvider';
import { fakeApi } from '../test/fake-api';
import { renderPage } from '../test/render-auth';
import i18n, { resolveLanguage, setLanguage } from './index';
import { LanguageSwitcher } from './LanguageSwitcher';

const me = (preferredLocale: 'en' | 'vi' | null) => ({
  id: 'u1',
  name: 'Lan',
  email: 'lan@example.com',
  role: 'USER',
  preferredLocale,
  mustChangePassword: false,
});

const setBrowser = (languages: string[]) =>
  Object.defineProperty(window.navigator, 'languages', { value: languages, configurable: true });

/** T130: US12 two languages (R§15). */
describe('resolveLanguage: account → localStorage → browser vi* → en', () => {
  it('happy: a non-null account value wins over everything', () => {
    expect(resolveLanguage({ account: 'vi', stored: 'en', browser: ['en-US'] })).toBe('vi');
    expect(resolveLanguage({ account: 'en', stored: 'vi', browser: ['vi-VN'] })).toBe('en');
  });

  it('happy: a null account falls to localStorage, then to the browser', () => {
    expect(resolveLanguage({ account: null, stored: 'vi', browser: ['en-US'] })).toBe('vi');
    expect(resolveLanguage({ account: null, stored: null, browser: ['vi-VN', 'en'] })).toBe('vi');
    expect(resolveLanguage({ browser: ['VI'] })).toBe('vi');
  });

  it('negative: nothing known, or no vi* in the browser list → en', () => {
    expect(resolveLanguage({})).toBe('en');
    expect(resolveLanguage({ browser: ['fr-FR', 'en-US'] })).toBe('en');
  });

  it('validation: an unsupported stored or account value is ignored', () => {
    expect(resolveLanguage({ account: 'fr', stored: 'de', browser: ['vi'] })).toBe('vi');
    expect(resolveLanguage({ account: 'fr', stored: 'de', browser: [] })).toBe('en');
  });
});

describe('start-up language', () => {
  afterEach(() => {
    localStorage.clear();
    setBrowser(['en-US']);
  });

  it('edge: a fresh start with a vi browser and nothing stored → vi and <html lang="vi">', async () => {
    localStorage.clear();
    setBrowser(['vi-VN']);
    vi.resetModules();
    const fresh = await import('./index');
    expect(fresh.default.language).toBe('vi');
    expect(document.documentElement.lang).toBe('vi');
  });

  it('edge: localStorage wins over the browser at start-up', async () => {
    localStorage.setItem('seats.lang', 'en');
    setBrowser(['vi-VN']);
    vi.resetModules();
    const fresh = await import('./index');
    expect(fresh.default.language).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('LanguageSwitcher', () => {
  beforeEach(() => {
    localStorage.clear();
    setBrowser(['en-US']);
    setLanguage('en');
  });

  it('happy: signed out — switching changes the UI, <html lang> and localStorage; nothing is sent', () => {
    render(<LanguageSwitcher />);
    fireEvent.change(screen.getByTestId('language-switcher'), { target: { value: 'vi' } });
    expect(i18n.language).toBe('vi');
    expect(document.documentElement.lang).toBe('vi');
    expect(localStorage.getItem('seats.lang')).toBe('vi');
    expect(screen.getByLabelText('Ngôn ngữ')).toBeTruthy();
  });

  it('happy: signed in — switching saves the choice with PATCH /me/preferences', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-1');
    const api = fakeApi({
      'GET /api/me': { status: 200, body: me('en') },
      'PATCH /api/me/preferences': { status: 200, body: { preferredLocale: 'vi', version: 2 } },
    });
    renderPage(<LanguageSwitcher />, { path: '/', route: '/', fetchFn: api.fetchFn });
    fireEvent.change(await screen.findByTestId('language-switcher'), { target: { value: 'vi' } });
    await waitFor(() =>
      expect(api.calls()).toContainEqual({ key: 'PATCH /api/me/preferences', body: { preferredLocale: 'vi' }, auth: 'Bearer tok-1' }),
    );
    expect(document.documentElement.lang).toBe('vi');
  });

  it('negative: the save fails → the UI still switches and nothing throws', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-1');
    const api = fakeApi({
      'GET /api/me': { status: 200, body: me('en') },
      'PATCH /api/me/preferences': { status: 500, body: { code: 'INTERNAL' } },
    });
    renderPage(<LanguageSwitcher />, { path: '/', route: '/', fetchFn: api.fetchFn });
    fireEvent.change(await screen.findByTestId('language-switcher'), { target: { value: 'vi' } });
    await waitFor(() => expect(api.calls().some((c) => c.key === 'PATCH /api/me/preferences')).toBe(true));
    expect(i18n.language).toBe('vi');
  });

  it('happy: at login the account value wins over localStorage; a null one is saved once with the device choice', async () => {
    localStorage.setItem('seats.lang', 'en');
    const logins = [me('vi'), me(null)];
    const api = fakeApi({
      'POST /api/auth/login': () => ({ status: 200, body: { token: 'tok-1', user: logins.shift(), mustChangePassword: false } }),
      'PATCH /api/me/preferences': { status: 200, body: { preferredLocale: 'en', version: 2 } },
    });
    function Login() {
      const { login } = useAuth();
      return <button onClick={() => void login('lan@example.com', 'password1')}>go</button>;
    }
    renderPage(<Login />, { path: '/', route: '/', fetchFn: api.fetchFn });
    fireEvent.click(screen.getByText('go'));
    await waitFor(() => expect(i18n.language).toBe('vi'));
    expect(document.documentElement.lang).toBe('vi');
    expect(api.calls().some((c) => c.key === 'PATCH /api/me/preferences')).toBe(false);
    setLanguage('en');
    fireEvent.click(screen.getByText('go'));
    await waitFor(() =>
      expect(api.calls().filter((c) => c.key === 'PATCH /api/me/preferences').map((c) => c.body)).toEqual([{ preferredLocale: 'en' }]),
    );
  });

  it('edge: a null account value at GET /me keeps the device choice and sends no PATCH', async () => {
    localStorage.setItem(TOKEN_KEY, 'tok-1');
    setLanguage('vi');
    const api = fakeApi({ 'GET /api/me': { status: 200, body: me(null) } });
    renderPage(<LanguageSwitcher />, { path: '/', route: '/', fetchFn: api.fetchFn });
    await screen.findByTestId('language-switcher');
    expect(i18n.language).toBe('vi');
    expect(api.calls().map((c) => c.key)).toEqual(['GET /api/me']);
  });

  it('edge: a key missing in vi falls back to en', () => {
    i18n.addResource('en', 'common', 'onlyInEnglishProbe', 'English only');
    setLanguage('vi');
    expect(i18n.t('common.onlyInEnglishProbe')).toBe('English only');
  });
});
