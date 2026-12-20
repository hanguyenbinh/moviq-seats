import { Clock } from '../../../shared/application/clock';
import { UnitOfWork } from '../../../shared/application/unit-of-work';
import { dayBounds } from '../day-bounds';
import { DashboardEventRow, OpsReads } from '../ops-reads';

const CLOSEST_TO_FULL = 5;

export interface DashboardView {
  users: { total: number; active: number; disabled: number };
  events: { upcoming: number; past: number; cancelled: number; full: number; withWaitlist: number };
  registrations: { confirmed: number; waitlisted: number };
  signupsToday: number;
  closestToFull: Array<{ id: string; title: string; fillRate: number }>;
  outboxPending: number;
  outboxDead: number;
}

/** GET /admin/dashboard?tz (contracts/api.md §Admin; R§13). */
export class DashboardQuery {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly reads: OpsReads,
    private readonly clock: Clock,
  ) {}

  async execute(tz: string): Promise<DashboardView> {
    const now = this.clock.now();
    const scope = this.uow.read();
    const { from, to } = dayBounds(now, tz);
    const [users, events, registrations, signupsToday, outbox] = await Promise.all([
      this.reads.userCounts(scope),
      this.reads.dashboardEvents(scope),
      this.reads.registrationCounts(scope),
      this.reads.registrationsCreatedBetween(scope, from, to),
      this.reads.deliveryCounts(scope, []),
    ]);
    const upcoming = events.filter((e) => e.status === 'SCHEDULED' && e.startsAt.getTime() > now.getTime());
    const fillRate = (e: DashboardEventRow): number => e.confirmedCount / e.capacity;
    return {
      users: { total: users.active + users.disabled, active: users.active, disabled: users.disabled },
      events: {
        upcoming: upcoming.length,
        past: events.filter((e) => e.status === 'SCHEDULED' && e.startsAt.getTime() <= now.getTime()).length,
        cancelled: events.filter((e) => e.status === 'CANCELLED').length,
        // Same meaning as the events list filters `full` and `hasWaitlist` (no status restriction).
        full: events.filter((e) => e.confirmedCount >= e.capacity).length,
        withWaitlist: events.filter((e) => e.waitlistCount > 0).length,
      },
      registrations,
      signupsToday,
      closestToFull: [...upcoming]
        .sort((a, b) => fillRate(b) - fillRate(a) || (a.id < b.id ? -1 : 1))
        .slice(0, CLOSEST_TO_FULL)
        .map((e) => ({ id: e.id, title: e.title, fillRate: fillRate(e) })),
      outboxPending: outbox.pending,
      outboxDead: outbox.dead,
    };
  }
}
