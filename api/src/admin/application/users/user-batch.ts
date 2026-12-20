import { lockWithActor } from '../../../shared/application/actor-check';
import { LockedUser, ReadScope, Tx, UnitOfWork } from '../../../shared/application/unit-of-work';
import { DomainError } from '../../../shared/domain/domain-error';
import { UserRepository } from '../../../identity/application/user.repository';
import { User } from '../../../identity/domain/user';

/** The admin who sends the request: id and the `tv` claim of the token (R§4 actor re-check). */
export interface AdminActor {
  id: string;
  tokenVersion: number;
}

export type LockedUsers = Map<string, LockedUser>;

/**
 * The one user lock batch of an admin write (R§4): actor, target and, when the last-admin rule applies, every ADMIN row,
 * locked together in id order. The actor is re-checked under the lock: ACTIVE, `tv` equal, role ADMIN, else UNAUTHENTICATED.
 */
export async function lockAdminBatch(
  tx: Tx,
  users: UserRepository,
  scope: ReadScope,
  p: { actor: AdminActor; targetId?: string; withAdmins: boolean; mode: 'share' | 'update' },
): Promise<LockedUsers> {
  const adminIds = p.withAdmins ? await users.adminIds(scope) : [];
  return lockWithActor(tx, { ...p.actor, role: 'ADMIN' }, [...(p.targetId ? [p.targetId] : []), ...adminIds], p.mode);
}

/** LAST_ADMIN (R§13): the ACTIVE admins excluding the target must not drop to zero when the target is one of them. */
export function assertNotLastAdmin(locked: LockedUsers, targetId: string): void {
  const target = locked.get(targetId);
  if (!target || target.role !== 'ADMIN' || target.status !== 'ACTIVE') return;
  const others = [...locked.values()].filter((u) => u.id !== targetId && u.role === 'ADMIN' && u.status === 'ACTIVE');
  if (others.length === 0) throw new DomainError('LAST_ADMIN');
}

/** The target read before the lock (to size the batch); unknown → NOT_FOUND before any lock is taken (R§12). */
export async function readTarget(uow: UnitOfWork, users: UserRepository, id: string): Promise<User> {
  const user = await users.findById(uow.read(), id);
  if (!user) throw new DomainError('NOT_FOUND');
  return user;
}

/** The target re-read under the batch lock: the state every decision uses. */
export async function readLocked(tx: Tx, users: UserRepository, id: string): Promise<User> {
  const user = await users.findById(tx, id);
  if (!user) throw new DomainError('NOT_FOUND');
  return user;
}
