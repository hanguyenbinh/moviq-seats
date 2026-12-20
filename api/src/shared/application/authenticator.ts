export interface AuthUser {
  id: string;
  role: 'USER' | 'ADMIN';
  tokenVersion: number;
  mustChangePassword: boolean;
}

/** Turns the request's credentials into a user, or null when none were sent (R§3 step 3). */
export interface AuthenticatorPort {
  /** Throws DomainError(UNAUTHENTICATED) for a bad, expired or revoked credential. */
  authenticate(headers: Record<string, string | string[] | undefined>): Promise<AuthUser | null>;
}
