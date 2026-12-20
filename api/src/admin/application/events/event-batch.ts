import { LockedUser, Tx } from '../../../shared/application/unit-of-work';
import { lockWithActor } from '../../../shared/application/actor-check';
import { AdminActor } from '../users/user-batch';

export type LockedSet = Map<string, LockedUser>;

/**
 * The one user lock batch of an admin event write (R§4): the actor plus the other users the tx reads (organizer, target
 * user, promotion candidates), locked together in id order, `FOR SHARE` (no user row is written). The actor is re-checked
 * under the lock: ACTIVE, `tv` equal, role ADMIN, else UNAUTHENTICATED.
 */
export async function lockAdminSet(tx: Tx, actor: AdminActor, otherIds: string[]): Promise<LockedSet> {
  return lockWithActor(tx, { ...actor, role: 'ADMIN' }, otherIds, 'share');
}
