import { ClaimRow, IdempotencyStore, NewClaim } from '../../../src/shared/application/idempotency-store';

/** In-memory idempotency_key rows for unit specs that run the real CommandRunner (R§5). */
export class MemoryIdempotencyStore implements IdempotencyStore {
  rows = new Map<string, ClaimRow>();

  async find(userId: string, key: string): Promise<ClaimRow | null> {
    const r = this.rows.get(`${userId}:${key}`);
    return r ? { ...r } : null;
  }
  async insert(c: NewClaim): Promise<boolean> {
    if (this.rows.has(`${c.userId}:${c.key}`)) return false;
    this.rows.set(`${c.userId}:${c.key}`, {
      status: 'IN_PROGRESS',
      requestHash: c.requestHash,
      leaseToken: c.leaseToken,
      lockedUntil: c.lockedUntil,
      expiresAt: c.expiresAt,
      responseStatus: null,
      responseBody: null,
    });
    return true;
  }
  async takeOver(): Promise<boolean> {
    return false;
  }
  async complete(_tx: unknown, userId: string, key: string, token: string, status: number, body: unknown): Promise<boolean> {
    const r = this.rows.get(`${userId}:${key}`);
    if (!r || r.leaseToken !== token) return false;
    Object.assign(r, { status: 'COMPLETED', responseStatus: status, responseBody: body });
    return true;
  }
  async release(userId: string, key: string): Promise<void> {
    this.rows.delete(`${userId}:${key}`);
  }
  async heartbeat(): Promise<boolean> {
    return true;
  }
}
