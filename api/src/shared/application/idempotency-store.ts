import { Tx } from './unit-of-work';

export interface ClaimRow {
  status: 'IN_PROGRESS' | 'COMPLETED';
  requestHash: string;
  leaseToken: string;
  lockedUntil: Date;
  expiresAt: Date;
  responseStatus: number | null;
  responseBody: unknown;
}

export interface NewClaim {
  userId: string;
  key: string;
  method: string;
  route: string;
  requestHash: string;
  leaseToken: string;
  lockedUntil: Date;
  expiresAt: Date;
}

/** idempotency_key rows (R§5). Guarded updates read the affected-row count (R§20). */
export interface IdempotencyStore {
  find(userId: string, key: string): Promise<ClaimRow | null>;
  /** INSERT … ON CONFLICT DO NOTHING; false on conflict. */
  insert(claim: NewClaim): Promise<boolean>;
  /** Take-over of an expired claim: `WHERE lease_token = oldToken`. */
  takeOver(claim: NewClaim, oldToken: string): Promise<boolean>;
  /** In the caller's tx: IN_PROGRESS → COMPLETED `WHERE lease_token = token AND status = 'IN_PROGRESS'`. */
  complete(tx: Tx, userId: string, key: string, token: string, status: number, body: unknown): Promise<boolean>;
  /** Deletes the claim `WHERE lease_token = token AND status = 'IN_PROGRESS'` (never a committed key). */
  release(userId: string, key: string, token: string): Promise<void>;
  heartbeat(userId: string, key: string, token: string, lockedUntil: Date): Promise<boolean>;
}

/** Per-event FIFO admission (R§3 8b). */
export interface Admission {
  /** Resolves with a release function; throws DomainError(BUSY_RETRY) after the wait limit. */
  acquire(eventId: string): Promise<() => void>;
}
