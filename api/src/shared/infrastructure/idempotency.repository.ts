import { MikroORM } from '@mikro-orm/postgresql';
import { ClaimRow, IdempotencyStore, NewClaim } from '../application/idempotency-store';
import { Tx } from '../application/unit-of-work';
import { emOf } from './db/em-of';
import { IdempotencyKeyEntity } from './persistence/idempotency-key.entity';

/** idempotency_key through the ORM (R§5, R§20; T031). Reads and claims use the write pool, outside the effect tx. */
export class IdempotencyRepository implements IdempotencyStore {
  constructor(private readonly orm: MikroORM) {}

  async find(userId: string, key: string): Promise<ClaimRow | null> {
    const row = await this.orm.em.fork().findOne(IdempotencyKeyEntity, { userId, key });
    return row
      ? {
          status: row.status,
          requestHash: row.requestHash,
          leaseToken: row.leaseToken,
          lockedUntil: row.lockedUntil,
          expiresAt: row.expiresAt,
          responseStatus: row.responseStatus,
          responseBody: row.responseBody,
        }
      : null;
  }

  async insert(c: NewClaim): Promise<boolean> {
    const res = await this.orm.em
      .fork()
      .createQueryBuilder(IdempotencyKeyEntity)
      .insert({ ...c, status: 'IN_PROGRESS' })
      .onConflict(['userId', 'key'])
      .ignore()
      .execute('run');
    return res.affectedRows === 1;
  }

  async takeOver(c: NewClaim, oldToken: string): Promise<boolean> {
    const n = await this.orm.em.fork().nativeUpdate(
      IdempotencyKeyEntity,
      { userId: c.userId, key: c.key, leaseToken: oldToken },
      {
        status: 'IN_PROGRESS',
        method: c.method,
        route: c.route,
        requestHash: c.requestHash,
        leaseToken: c.leaseToken,
        lockedUntil: c.lockedUntil,
        expiresAt: c.expiresAt,
        responseStatus: null,
        responseBody: null,
      },
    );
    return n === 1;
  }

  async complete(tx: Tx, userId: string, key: string, token: string, status: number, body: unknown): Promise<boolean> {
    const n = await emOf(tx).nativeUpdate(
      IdempotencyKeyEntity,
      { userId, key, leaseToken: token, status: 'IN_PROGRESS' },
      { status: 'COMPLETED', responseStatus: status, responseBody: body },
    );
    return n === 1;
  }

  async release(userId: string, key: string, token: string): Promise<void> {
    await this.orm.em.fork().nativeDelete(IdempotencyKeyEntity, { userId, key, leaseToken: token, status: 'IN_PROGRESS' });
  }

  async heartbeat(userId: string, key: string, token: string, lockedUntil: Date): Promise<boolean> {
    const n = await this.orm.em
      .fork()
      .nativeUpdate(IdempotencyKeyEntity, { userId, key, leaseToken: token, status: 'IN_PROGRESS' }, { lockedUntil });
    return n === 1;
  }
}
