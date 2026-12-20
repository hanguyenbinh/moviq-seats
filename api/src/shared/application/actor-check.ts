import { DomainError } from '../domain/domain-error';
import { LockedUser, Tx } from './unit-of-work';

/** The caller as the request's token states it: id, the `tv` claim and, for admin writes, the required role (R§4). */
export interface ActorClaim {
  id: string;
  tokenVersion: number;
  role?: 'ADMIN';
}

/**
 * The actor re-check of R§4, the one rule for every write tx: under the user lock the caller must still be `ACTIVE`, carry
 * the same `token_version` as the token and, for admin writes, still have `role = ADMIN`; else 401 `UNAUTHENTICATED`.
 */
export function assertActor(locked: LockedUser | undefined, claim: ActorClaim): void {
  if (!locked || locked.status !== 'ACTIVE' || locked.tokenVersion !== claim.tokenVersion || (claim.role !== undefined && locked.role !== claim.role)) {
    throw new DomainError('UNAUTHENTICATED');
  }
}

/**
 * The one user lock batch of a tx (R§4): the caller plus every other user the tx reads, locked together in id order, then the
 * caller re-checked. Returns the locked rows by id. No user row is locked twice.
 */
export async function lockWithActor(
  tx: Tx,
  actor: ActorClaim,
  otherIds: readonly string[],
  mode: 'share' | 'update',
): Promise<Map<string, LockedUser>> {
  const ids = [...new Set([actor.id, ...otherIds])];
  const locked = new Map((await tx.lockUserSet(ids, mode)).map((u) => [u.id, u]));
  assertActor(locked.get(actor.id), actor);
  return locked;
}
