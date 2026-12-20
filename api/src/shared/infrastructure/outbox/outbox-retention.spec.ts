import { MikroORM } from '@mikro-orm/postgresql';
import { FixedClock } from '../../../../test/support/fakes';
import { OutboxOpsRepository } from './outbox.repository';

const BATCH = 500;

/** Replaces the two DB steps of retention so the loop (batches, progress, budget, abort) runs without a database. */
class ScriptedOps extends OutboxOpsRepository {
  limits: number[] = [];
  deletedIds: string[] = [];
  constructor(
    private readonly pages: string[][],
    private readonly canDelete: (id: string) => boolean = () => true,
    private readonly onPage: (n: number) => void = () => undefined,
  ) {
    super({} as MikroORM, new FixedClock());
  }
  protected override async candidateIds(_cutoff: Date, limit: number): Promise<string[]> {
    this.limits.push(limit);
    this.onPage(this.limits.length);
    return this.pages.shift() ?? [];
  }
  protected override async deleteIfDeletable(id: string): Promise<number> {
    if (!this.canDelete(id)) return 0;
    this.deletedIds.push(id);
    return 1;
  }
}

const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => String(from + i));

/** Review B1: retention drains every deletable event, in batches, until a short batch (R§7; CT-23). */
describe('OutboxOpsRepository.runRetention loop', () => {
  it('happy: more than one batch is deleted in one run, the loop stops at the first short batch', async () => {
    const ops = new ScriptedOps([ids(1, BATCH), ids(501, BATCH), ids(1001, 3)]);
    expect(await ops.runRetention()).toBe(1003);
    expect(ops.limits).toEqual([BATCH, BATCH, BATCH]);
  });

  it('edge: nothing to delete → 0 after one query', async () => {
    const ops = new ScriptedOps([[]]);
    expect(await ops.runRetention()).toBe(0);
    expect(ops.limits).toHaveLength(1);
  });

  it('edge: a full batch of which nothing could be deleted ends the run (no hot loop on the same rows)', async () => {
    const ops = new ScriptedOps([ids(1, BATCH), ids(1, BATCH), ids(1, BATCH)], () => false);
    expect(await ops.runRetention()).toBe(0);
    expect(ops.limits).toHaveLength(1);
  });

  it('negative: an abort signal raised during a batch stops the run after that batch', async () => {
    const abort = new AbortController();
    const ops = new ScriptedOps([ids(1, BATCH), ids(501, BATCH)], () => true, (n) => {
      if (n === 1) abort.abort();
    });
    const deleted = await ops.runRetention(undefined, { signal: abort.signal });
    expect(ops.limits).toHaveLength(1);
    expect(deleted).toBeLessThanOrEqual(BATCH);
  });

  it('negative: an exhausted time budget stops the run before another batch', async () => {
    const ops = new ScriptedOps([ids(1, BATCH), ids(501, BATCH)]);
    expect(await ops.runRetention(undefined, { budgetMs: 0 })).toBe(0);
    expect(ops.limits).toHaveLength(0);
  });
});
