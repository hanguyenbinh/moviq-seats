import { CachePort } from '../../shared/application/cache';
import { Clock } from '../../shared/application/clock';
import { Job } from '../../shared/application/job';
import { UnitOfWork } from '../../shared/application/unit-of-work';
import { EventRepository } from './event.repository';
import { PromoteService } from './promote.service';

/** Events looked at per run. */
const BATCH = 100;

/**
 * Promotion sweeper (R§6, R§7; every 10 s): events with a free seat and a waitlist (left after a capped promotion)
 * get promote(min(free seats, 50)), reason SWEEPER, freed_by null; one tx per event, condition re-checked under its lock.
 */
export class PromotionSweeperJob implements Job {
  readonly name = 'promotion-sweeper';
  readonly intervalMs = 10_000;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly events: EventRepository,
    private readonly promote: PromoteService,
    private readonly cache: CachePort,
    private readonly clock: Clock,
    /** Called with the event id and the error when one event's tx fails; the run goes on with the next event. */
    private readonly onError: (eventId: string, err: unknown) => void = () => undefined,
  ) {}

  async run(signal: AbortSignal): Promise<void> {
    const ids = await this.events.needingPromotion(this.uow.read(), this.clock.now(), BATCH);
    for (const id of ids) {
      if (signal.aborted) return;
      try {
        await this.sweepOne(id);
      } catch (err) {
        // Shutdown (abort) is not a per-event failure: let it surface. Anything else must not starve the other events (R§7).
        if (signal.aborted) throw err;
        this.onError(id, err);
      }
    }
  }

  private async sweepOne(id: string): Promise<void> {
    await this.uow.write(async (tx) => {
      await tx.lockEvents([id]);
      const event = await this.events.findById(tx, id);
      const now = this.clock.now();
      const s = event?.snapshot();
      if (!event || !s || s.status !== 'SCHEDULED' || now >= s.startsAt || s.waitlistCount === 0 || s.confirmedCount >= s.capacity) return;
      const n = s.capacity - s.confirmedCount;
      const candidates = await this.promote.candidates(tx, id, n);
      const locked = new Map((await tx.lockUserSet(candidates.map((c) => c.snapshot().userId), 'share')).map((u) => [u.id, u.status]));
      const out = event.promote({
        n,
        now,
        candidates: candidates.map((r) => ({ registration: r, userStatus: locked.get(r.snapshot().userId) ?? 'DELETED' })),
      });
      if (!out.promoted.length && !out.removed.length) return;
      await this.events.update(tx, event);
      await this.promote.apply(tx, { event, out, reason: 'SWEEPER', freedBy: null, requestId: `job:${this.name}` });
      const { version } = event.snapshot();
      tx.afterCommit(async () => {
        await this.cache.raiseFloor(`event:${id}`, version);
      });
    });
  }
}
