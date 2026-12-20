import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, createApiClient, type ApiClient } from '../api/client';
import { SessionProvider } from '../app/session';
import { formErrorText } from './form';
import i18n, { LANGUAGES, setLanguage, type Language } from '../i18n';

export const TOKEN_KEY = 'seats.token';

export interface Account {
  id: string;
  name: string;
  email: string;
  role: 'USER' | 'ADMIN';
  preferredLocale: Language | null;
}

export interface Me extends Account {
  mustChangePassword: boolean;
}

export interface AuthContextValue {
  user: Me | null;
  /** False while a stored token is being checked with GET /me. */
  ready: boolean;
  api: ApiClient;
  login(email: string, password: string): Promise<{ mustChangePassword: boolean }>;
  register(input: { name: string; email: string; password: string }): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  logoutEverywhere(): Promise<void>;
  logout(): void;
  /** Switches the UI language and, when signed in, saves it (PATCH /me/preferences, R§15). */
  chooseLanguage(lang: Language): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const currentLanguage = (): Language => (LANGUAGES.includes(i18n.language as Language) ? (i18n.language as Language) : 'en');

const readToken = (): string | null => (typeof localStorage === 'undefined' ? null : localStorage.getItem(TOKEN_KEY));

/**
 * Token in localStorage (R§10 trade-off), user from the login answer or GET /me. Only UNAUTHENTICATED signs out
 * (contracts/api.md §Error codes). Feeds SessionProvider for the route guards.
 */
export function AuthProvider({ children, fetchFn }: { children: ReactNode; fetchFn?: typeof fetch }) {
  const tokenRef = useRef<string | null>(readToken());
  const [user, setUser] = useState<Me | null>(null);
  const [ready, setReady] = useState(tokenRef.current === null);
  const [bootError, setBootError] = useState<ApiError | null>(null);
  const [bootTry, setBootTry] = useState(0);
  const { t } = useTranslation();

  const storeToken = useCallback((token: string | null) => {
    tokenRef.current = token;
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }, []);

  const logout = useCallback(() => {
    storeToken(null);
    setUser(null);
  }, [storeToken]);

  const requirePasswordChange = useCallback(() => setUser((u) => (u && !u.mustChangePassword ? { ...u, mustChangePassword: true } : u)), []);

  const api = useMemo(
    () => createApiClient({ getToken: () => tokenRef.current, onUnauthenticated: logout, onPasswordChangeRequired: requirePasswordChange, fetchFn }),
    [fetchFn, logout, requirePasswordChange],
  );

  useEffect(() => {
    if (!tokenRef.current) return;
    let live = true;
    api
      .request<Me>('GET', '/api/me')
      .then((me) => {
        if (!live) return;
        setUser(me);
        setReady(true);
      })
      .catch((err: unknown) => {
        if (!live) return;
        // Only UNAUTHENTICATED signs out (the client already cleared the token); 5xx / network keep it and offer a retry.
        if (err instanceof ApiError && err.code !== 'UNAUTHENTICATED') setBootError(err);
        else if (!(err instanceof ApiError)) setBootError(new ApiError(0, 'INTERNAL'));
        else setReady(true);
      });
    return () => {
      live = false;
    };
  }, [api, bootTry]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await api.request<{ token: string; user: Account; mustChangePassword: boolean }>('POST', '/api/auth/login', {
        body: { email, password },
      });
      storeToken(res.token);
      setUser({ ...res.user, mustChangePassword: res.mustChangePassword });
      setReady(true);
      // R§15: the account's choice wins; a never-chosen account saves the current choice once.
      if (res.user.preferredLocale) setLanguage(res.user.preferredLocale);
      else void api.request('PATCH', '/api/me/preferences', { body: { preferredLocale: currentLanguage() } }).catch(() => undefined);
      return { mustChangePassword: res.mustChangePassword };
    },
    [api, storeToken],
  );

  const register = useCallback(
    async (input: { name: string; email: string; password: string }) => {
      const res = await api.request<{ token: string; user: Account }>('POST', '/api/auth/register', {
        body: { ...input, locale: currentLanguage() },
      });
      storeToken(res.token);
      setUser({ ...res.user, mustChangePassword: false });
      setReady(true);
    },
    [api, storeToken],
  );

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const res = await api.request<{ token: string }>('POST', '/api/me/password', { body: { currentPassword, newPassword } });
      storeToken(res.token);
      setUser((u) => (u ? { ...u, mustChangePassword: false } : u));
    },
    [api, storeToken],
  );

  const logoutEverywhere = useCallback(async () => {
    await api.request('POST', '/api/me/logout-all');
    logout();
  }, [api, logout]);

  const chooseLanguage = useCallback(
    async (lang: Language) => {
      setLanguage(lang);
      if (!tokenRef.current) return;
      await api.request('PATCH', '/api/me/preferences', { body: { preferredLocale: lang } });
      setUser((u) => (u ? { ...u, preferredLocale: lang } : u));
    },
    [api],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ user, ready, api, login, register, changePassword, logoutEverywhere, logout, chooseLanguage }),
    [user, ready, api, login, register, changePassword, logoutEverywhere, logout, chooseLanguage],
  );
  const session = useMemo(() => ({ user: user ? { id: user.id, name: user.name, role: user.role, mustChangePassword: user.mustChangePassword } : null }), [user]);

  return (
    <AuthContext.Provider value={value}>
      {/* Until a stored token is checked, guards would see no user and redirect a signed-in reload to /login. */}
      <SessionProvider value={session}>
        {ready ? (
          children
        ) : bootError ? (
          <section role="alert">
            <p>{formErrorText(t, bootError)}</p>
            <button
              type="button"
              onClick={() => {
                setBootError(null);
                setBootTry((n) => n + 1);
              }}
            >
              {t('common.retry')}
            </button>
          </section>
        ) : null}
      </SessionProvider>
    </AuthContext.Provider>
  );
}

/** Like `useAuth`, but null outside AuthProvider (the Layout is also rendered without one). */
export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
