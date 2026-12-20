import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { NotFoundPage } from '../pages/NotFoundPage';
import { ErrorBoundary } from './ErrorBoundary';
import { Layout } from './Layout';
import { RequireAdmin } from './RequireAdmin';
import { RequireAuth } from './RequireAuth';
import { useSession } from './session';

export interface AppRoute {
  path: string;
  element: ReactNode;
  auth?: 'user' | 'admin';
}

const guard = (r: AppRoute): ReactNode =>
  r.auth === 'admin' ? <RequireAdmin>{r.element}</RequireAdmin> : r.auth === 'user' ? <RequireAuth>{r.element}</RequireAuth> : r.element;

/** An account that must change its password sees only `/account` (contracts/api.md: PASSWORD_CHANGE_REQUIRED). */
function PasswordGate({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const loc = useLocation();
  if (user?.mustChangePassword && loc.pathname !== '/account') return <Navigate to="/account" replace />;
  return <>{children}</>;
}

/** Route table of R§14; pages are added by later tasks through `extraRoutes` (T040). */
export function AppRoutes({ extraRoutes = [], bell }: { extraRoutes?: AppRoute[]; bell?: ReactNode }) {
  return (
    <Layout bell={bell}>
      <ErrorBoundary>
        <PasswordGate>
        <Routes>
          {extraRoutes.map((r) => (
            <Route key={r.path} path={r.path} element={guard(r)} />
          ))}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </PasswordGate>
      </ErrorBoundary>
    </Layout>
  );
}
