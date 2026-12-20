import { createContext, useContext, type ReactNode } from 'react';

export interface SessionUser {
  id: string;
  name: string;
  role: 'USER' | 'ADMIN';
  /** True while the account must change its password: every page but `/account` redirects there. */
  mustChangePassword?: boolean;
}

export interface Session {
  user: SessionUser | null;
}

const SessionContext = createContext<Session>({ user: null });

/** Signed-in user for route guards (filled by the auth flow in US1). */
export function SessionProvider({ value, children }: { value: Session; children: ReactNode }) {
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export const useSession = (): Session => useContext(SessionContext);
