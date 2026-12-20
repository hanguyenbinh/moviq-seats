/**
 * Transaction port (R§4). Application code never sees SQL or the ORM (R§20): a `Tx` / `ReadScope` is an opaque handle
 * that infrastructure repositories turn back into their MikroORM EntityManager.
 */
export interface ReadScope {
  readonly kind: 'read' | 'snapshot' | 'write';
}

export interface LockedUser {
  id: string;
  role: 'USER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED' | 'DELETED';
  tokenVersion: number;
}

export interface Tx extends ReadScope {
  readonly kind: 'write';
  /** Locks event rows `FOR UPDATE` in ascending id order. */
  lockEvents(ids: string[]): Promise<void>;
  /** One user lock batch per tx (R§4): ids in ascending order, `FOR SHARE` or `FOR UPDATE`. */
  lockUserSet(ids: string[], mode: 'share' | 'update'): Promise<LockedUser[]>;
  /** Runs after COMMIT, best effort, never changes the answer (R§5). */
  afterCommit(fn: () => Promise<void> | void): void;
  /** Runs as the last step inside the tx, after every write and the `beforeCommit` test point; a throw rolls back. */
  beforeCommit(fn: () => Promise<void>): void;
}

export interface UnitOfWork {
  /** Write pool tx (timeouts from the pool's connection options); one retry on 40P01 (R§4). */
  write<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** `REPEATABLE READ` read-only tx on the read pool (R§9 snapshots). */
  readSnapshot<T>(fn: (scope: ReadScope) => Promise<T>): Promise<T>;
  /** Single reads on the read pool, no tx. */
  read(): ReadScope;
}
