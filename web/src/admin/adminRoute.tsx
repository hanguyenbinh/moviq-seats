import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppRoute } from '../app/Router';

const AdminRoutes = lazy(() => import('./AdminRoutes'));

function Loading() {
  const { t } = useTranslation();
  return <p role="status">{t('admin.state.loading')}</p>;
}

/** The lazy `/admin/*` route behind `RequireAdmin` (contracts §Web routes): the admin chunk loads only for admins. */
export const adminRoute: AppRoute = {
  path: '/admin/*',
  element: (
    <Suspense fallback={<Loading />}>
      <AdminRoutes />
    </Suspense>
  ),
  auth: 'admin',
};
