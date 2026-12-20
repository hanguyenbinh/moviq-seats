import { MikroORM } from '@mikro-orm/postgresql';
import { FixedClock } from '../../test/support/fakes';
import { Job } from '../shared/application/job';
import { Scheduler } from './scheduler';

/** A tick that fires after `stop()` starts nothing. */
describe('Scheduler tick after stop', () => {
  it('edge: no job starts once the scheduler is stopped', async () => {
    let runs = 0;
    const job = { name: 'j', intervalMs: 1, run: async () => void (runs += 1) } as unknown as Job;
    const scheduler = new Scheduler({} as MikroORM, [job], 'i', { tickMs: 1, leaseMs: 1000, renewMs: 100 }, new FixedClock());
    await scheduler.stop();
    (scheduler as unknown as { tick(): void }).tick();
    expect(runs).toBe(0);
  });
});
