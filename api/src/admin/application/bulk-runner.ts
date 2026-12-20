import { BulkCommandRunnerPort, CommandResult, RunResult } from '../../shared/application/command-runner';
import { Tx } from '../../shared/application/unit-of-work';

export interface BulkCall {
  actorId: string;
  /** Raw `Idempotency-Key` header. */
  key: string | undefined;
  route: string;
  action: string;
  ids: string[];
  requestId: string;
}

/**
 * Admin bulk routes (R§5): one outer claim over `(action, sorted unique ids)`, each id in its own tx under a derived item key,
 * a heartbeat on the outer lease, a transient item failure stops the run (503) and a retry replays the finished items.
 * All of that is the CommandRunner's `runBulk`; this class only gives it the admin's claim.
 */
export class BulkRunner {
  constructor(private readonly runner: BulkCommandRunnerPort) {}

  run(call: BulkCall, item: (id: string, tx: Tx) => Promise<CommandResult>): Promise<RunResult> {
    return this.runner.runBulk(
      {
        userId: call.actorId,
        key: call.key,
        method: 'POST',
        route: call.route,
        hashInput: null,
        action: call.action,
        ids: call.ids,
        requestId: call.requestId,
      },
      item,
    );
  }
}
