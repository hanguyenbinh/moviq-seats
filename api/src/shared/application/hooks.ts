/** Named pause points for concurrency tests (R§19). No-ops outside NODE_ENV=test. */
export type HookPoint =
  | 'afterDbReadBeforeRefill'
  | 'beforeCommit'
  | 'afterAuditInsert'
  | 'beforePromotionUserLock'
  | 'beforeDispatch'
  | 'afterCommitBeforeResponse'
  | 'afterTargetRead'
  /** CommandRunner: claim insert conflicted, before the select (deleted-row loop test). */
  | 'afterClaimConflict'
  /** UnitOfWork: right after COMMIT returned (a throw here stands for a lost COMMIT acknowledgement, CT-29). */
  | 'afterCommit';

export interface Hooks {
  point(name: HookPoint, instance?: string): Promise<void>;
}

export const NO_HOOKS: Hooks = { point: async () => undefined };
