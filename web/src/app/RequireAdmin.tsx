import type { ReactNode } from 'react';
import { ForbiddenPage } from '../pages/ForbiddenPage';
import { RequireAuth } from './RequireAuth';
import { useSession } from './session';

/** Shows the Forbidden page to non-admins (T040); anonymous users go to login first. */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { user } = useSession();
  if (user && user.role !== 'ADMIN') return <ForbiddenPage />;
  return <RequireAuth>{children}</RequireAuth>;
}
