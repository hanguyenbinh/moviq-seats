/**
 * Login and password-change failure counters (R§10). Keys hold `sha256(lower(email))`, never the email.
 * Every method fails open when Redis is unreachable (R§11, recorded risk R§17).
 */
export interface LoginThrottle {
  /** Seconds left on the `(ip, email)` lock (5 failures in 15 min), 0 when not locked. Read-only. */
  lockedFor(ip: string, email: string): Promise<number>;
  /**
   * Atomic check-and-count before the password is verified: counts this attempt and returns 0 when it may go on (it
   * was one of the first 5 in the window), else the seconds left on the lock. Pair with `releaseAttempt` or `reset`
   * for an attempt that is not a failure.
   */
  reserveAttempt(ip: string, email: string): Promise<number>;
  /** Gives back a reserved attempt that did not fail (e.g. a disabled account with the right password). */
  releaseAttempt(ip: string, email: string): Promise<void>;
  /** True when the per-email total reached 50 failures in 15 min (→ 1 s delay, never a refusal). */
  emailSlowed(email: string): Promise<boolean>;
  /** Counts a failure in the per-email total (the `(ip, email)` count was taken by `reserveAttempt`). */
  recordFailure(ip: string, email: string): Promise<void>;
  /** A successful login resets the `(ip, email)` counter. */
  reset(ip: string, email: string): Promise<void>;
  /** Seconds left on the `pwfail:{userId}` lock (5 failures in 15 min), 0 when not locked. Read-only. */
  passwordLockedFor(userId: string): Promise<number>;
  /** Same as `reserveAttempt` for `pwfail:{userId}`: the reserved attempt stays counted unless released. */
  reservePasswordAttempt(userId: string): Promise<number>;
  /** Gives back a reserved password attempt whose current password was right (or whose user is gone). */
  releasePasswordAttempt(userId: string): Promise<void>;
}
