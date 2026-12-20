import { AuthCache } from '../../../src/identity/application/auth-cache';
import { LoginThrottle } from '../../../src/identity/application/login-throttle';
import { UserRepository } from '../../../src/identity/application/user.repository';
import { emailKey, User } from '../../../src/identity/domain/user';
import { ReadScope, Tx } from '../../../src/shared/application/unit-of-work';
import { DomainError } from '../../../src/shared/domain/domain-error';

/** In-memory app_user for identity unit specs (T043). Stores snapshots, like a table. */
export class FakeUsers implements UserRepository {
  rows = new Map<string, ReturnType<User['snapshot']>>();
  saves = 0;

  async findByEmail(_scope: ReadScope, email: string): Promise<User | null> {
    const key = email.trim().toLowerCase();
    const row = [...this.rows.values()].find((r) => r.email.toLowerCase() === key);
    return row ? User.restore(row) : null;
  }
  async findById(_scope: ReadScope, id: string): Promise<User | null> {
    const row = this.rows.get(id);
    return row ? User.restore(row) : null;
  }
  async insert(_tx: Tx, user: User): Promise<void> {
    const s = user.snapshot();
    if ([...this.rows.values()].some((r) => emailKey(r.email) === emailKey(s.email))) throw new DomainError('EMAIL_TAKEN');
    this.rows.set(s.id, s);
  }
  async save(_tx: Tx, user: User): Promise<void> {
    const s = user.snapshot();
    if ([...this.rows.values()].some((r) => r.id !== s.id && emailKey(r.email) === emailKey(s.email))) throw new DomainError('EMAIL_TAKEN');
    this.saves += 1;
    this.rows.set(s.id, s);
  }
  async adminIds(_scope: ReadScope): Promise<string[]> {
    return [...this.rows.values()].filter((r) => r.role === 'ADMIN').map((r) => r.id).sort();
  }
  put(user: User): User {
    this.rows.set(user.snapshot().id, user.snapshot());
    return user;
  }
  get(id: string) {
    return this.rows.get(id)!;
  }
}

/** Same thresholds as R§10 (5 per (ip,email), 50 per email, 5 per user); every lock lasts 900 s here. */
export class FakeLoginThrottle implements LoginThrottle {
  counts = new Map<string, number>();
  private n = (k: string) => this.counts.get(k) ?? 0;
  private add = (k: string) => this.counts.set(k, this.n(k) + 1);

  async lockedFor(ip: string, email: string): Promise<number> {
    return this.n(`${emailKey(email)}:${ip}`) >= 5 ? 900 : 0;
  }
  async emailSlowed(email: string): Promise<boolean> {
    return this.n(emailKey(email)) >= 50;
  }
  async reserveAttempt(ip: string, email: string): Promise<number> {
    const k = `${emailKey(email)}:${ip}`;
    this.add(k);
    return this.n(k) > 5 ? 900 : 0;
  }
  async releaseAttempt(ip: string, email: string): Promise<void> {
    this.release(`${emailKey(email)}:${ip}`);
  }
  async recordFailure(_ip: string, email: string): Promise<void> {
    this.add(emailKey(email));
  }
  async reset(ip: string, email: string): Promise<void> {
    this.counts.delete(`${emailKey(email)}:${ip}`);
  }
  async passwordLockedFor(userId: string): Promise<number> {
    return this.n(`pw:${userId}`) >= 5 ? 900 : 0;
  }
  async reservePasswordAttempt(userId: string): Promise<number> {
    this.add(`pw:${userId}`);
    return this.n(`pw:${userId}`) > 5 ? 900 : 0;
  }
  async releasePasswordAttempt(userId: string): Promise<void> {
    this.release(`pw:${userId}`);
  }
  private release(k: string): void {
    if (!this.counts.has(k)) return;
    if (this.n(k) <= 1) this.counts.delete(k);
    else this.counts.set(k, this.n(k) - 1);
  }
  set(key: string, n: number): void {
    this.counts.set(key, n);
  }
}

export class FakeAuthCache implements AuthCache {
  calls: Array<{ userId: string; version: number }> = [];
  async invalidate(userId: string, version: number): Promise<void> {
    this.calls.push({ userId, version });
  }
}
