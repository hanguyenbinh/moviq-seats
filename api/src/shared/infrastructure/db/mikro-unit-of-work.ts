import { IsolationLevel, LockMode } from '@mikro-orm/core';
import { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { Hooks } from '../../application/hooks';
import { LockedUser, ReadScope, Tx, UnitOfWork } from '../../application/unit-of-work';
import { DbStats } from '../../tokens';
import { EventEntity } from '../../../events/infrastructure/persistence/event.entity';
import { UserEntity } from '../../../identity/infrastructure/persistence/user.entity';
import { attachEm } from './em-of';
import { isDeadlock } from '../../application/transient-errors';

const byId = (ids: string[]) => [...new Set(ids)].sort();

class MikroTx implements Tx {
  readonly kind = 'write' as const;
  private userLockTaken = false;
  readonly after: Array<() => Promise<void> | void> = [];
  readonly last: Array<() => Promise<void>> = [];

  constructor(private readonly em: EntityManager) {
    attachEm(this, em);
  }

  async lockEvents(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.em.find(
      EventEntity,
      { id: { $in: byId(ids) } },
      { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE },
    );
  }

  async lockUserSet(ids: string[], mode: 'share' | 'update'): Promise<LockedUser[]> {
    if (this.userLockTaken) throw new Error('lockUserSet: one user lock batch per tx (R§4)');
    this.userLockTaken = true;
    const rows = await this.em.find(
      UserEntity,
      { id: { $in: byId(ids) } },
      {
        orderBy: { id: 'asc' },
        lockMode: mode === 'update' ? LockMode.PESSIMISTIC_WRITE : LockMode.PESSIMISTIC_READ,
      },
    );
    return rows.map((u) => ({ id: u.id, role: u.role, status: u.status, tokenVersion: u.tokenVersion }));
  }

  afterCommit(fn: () => Promise<void> | void): void {
    this.after.push(fn);
  }

  beforeCommit(fn: () => Promise<void>): void {
    this.last.push(fn);
  }
}

export interface UowLogger {
  warn(obj: object, msg: string): void;
}

/** UnitOfWork adapter over two MikroORM instances: `write` and `read` pools (R§4, R§20; T025). */
export class MikroUnitOfWork implements UnitOfWork {
  constructor(
    private readonly writeOrm: MikroORM,
    private readonly readOrm: MikroORM,
    private readonly hooks: Hooks,
    private readonly stats: DbStats,
    private readonly logger: UowLogger = { warn: () => undefined },
  ) {}

  async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.once(fn);
    } catch (e) {
      if (!isDeadlock(e)) throw e;
      this.stats.deadlockRetries += 1;
      return this.once(fn);
    }
  }

  private async once<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    let tx: MikroTx | undefined;
    const result = await this.writeOrm.em.fork().transactional(async (em) => {
      tx = new MikroTx(em as EntityManager);
      const r = await fn(tx);
      await em.flush();
      await this.hooks.point('beforeCommit');
      for (const f of tx.last) await f();
      await em.flush();
      return r;
    });
    await this.hooks.point('afterCommit');
    for (const f of tx!.after) {
      try {
        await f();
      } catch (e) {
        this.logger.warn({ err: e }, 'afterCommit callback failed');
      }
    }
    return result;
  }

  async readSnapshot<T>(fn: (scope: ReadScope) => Promise<T>): Promise<T> {
    return this.readOrm.em.fork().transactional(
      async (em) => fn(attachEm({ kind: 'snapshot' as const }, em as EntityManager)),
      { isolationLevel: IsolationLevel.REPEATABLE_READ, readOnly: true },
    );
  }

  read(): ReadScope {
    return attachEm({ kind: 'read' as const }, this.readOrm.em.fork());
  }
}
