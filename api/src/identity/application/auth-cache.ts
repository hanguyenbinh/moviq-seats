/** `user:{id}:auth` write path (R§9): after commit only, raise the floor to the user's new version. */
export interface AuthCache {
  invalidate(userId: string, version: number): Promise<void>;
}
