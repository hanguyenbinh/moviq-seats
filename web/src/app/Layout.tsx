import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useOptionalAuth } from '../auth/AuthProvider';
import { LanguageSwitcher } from '../i18n/LanguageSwitcher';
import { useSession } from './session';

/** One layout for every page: header with the main navigation, the language switcher and the notifications bell (R§14; T040). */
export function Layout({ children, bell }: { children?: ReactNode; bell?: ReactNode }) {
  const { t } = useTranslation();
  const { user } = useSession();
  const auth = useOptionalAuth();
  const navigate = useNavigate();
  return (
    <>
      <header className="app-header">
        <Link to="/" className="app-name">
          {t('common.appName')}
        </Link>
        <nav aria-label={t('common.nav.label')} data-testid="main-nav">
          {user ? (
            <>
              <Link to="/events/new">{t('common.nav.createEvent')}</Link>
              <Link to="/account">{t('common.nav.account')}</Link>
              {user.role === 'ADMIN' ? <Link to="/admin">{t('common.nav.admin')}</Link> : null}
              <button
                type="button"
                onClick={() => {
                  auth?.logout();
                  navigate('/');
                }}
              >
                {t('common.signOut')}
              </button>
            </>
          ) : (
            <>
              <Link to="/login">{t('common.signIn')}</Link>
              <Link to="/register">{t('common.nav.register')}</Link>
            </>
          )}
        </nav>
        <nav aria-label={t('common.notifications')} data-testid="notifications-bell">
          {user ? (bell ?? <span aria-hidden="true">🔔</span>) : null}
        </nav>
        <LanguageSwitcher />
      </header>
      <main>{children}</main>
    </>
  );
}
