import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';

const SECTIONS = [
  { key: 'dashboard', to: '/admin', end: true },
  { key: 'users', to: '/admin/users', end: false },
  { key: 'events', to: '/admin/events', end: false },
  { key: 'messages', to: '/admin/messages', end: false },
  { key: 'audit', to: '/admin/audit', end: false },
] as const;

/** One layout for every admin page: a sidebar of the five sections, the page beside it (R§13 UI). */
export function AdminLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="admin-layout">
      <nav aria-label={t('admin.nav.label')} className="admin-sidebar">
        <ul>
          {SECTIONS.map((s) => (
            <li key={s.key}>
              <NavLink to={s.to} end={s.end}>
                {t(`admin.nav.${s.key}`)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="admin-content">{children}</div>
    </div>
  );
}
