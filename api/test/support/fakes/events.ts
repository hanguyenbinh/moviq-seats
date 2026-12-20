import { EventRepository } from '../../../src/events/application/event.repository';
import { PromotionRow, RegistrationRepository } from '../../../src/events/application/registration.repository';
import { Event } from '../../../src/events/domain/event';
import { Registration } from '../../../src/events/domain/registration';
import { ReadScope, Tx } from '../../../src/shared/application/unit-of-work';

/** In-memory event table for events unit specs. */
export class FakeEvents implements EventRepository {
  rows = new Map<string, ReturnType<Event['snapshot']>>();
  async insert(_tx: Tx, event: Event): Promise<void> {
    this.rows.set(event.snapshot().id, event.snapshot());
  }
  async findById(_scope: ReadScope, id: string): Promise<Event | null> {
    const row = this.rows.get(id);
    return row ? Event.restore(row) : null;
  }
  async update(_tx: Tx, event: Event): Promise<void> {
    this.rows.set(event.snapshot().id, event.snapshot());
  }
  async needingPromotion(_scope: ReadScope, now: Date, limit: number): Promise<string[]> {
    return [...this.rows.values()]
      .filter((e) => e.status === 'SCHEDULED' && e.startsAt > now && e.waitlistCount > 0 && e.confirmedCount < e.capacity)
      .map((e) => e.id)
      .sort()
      .slice(0, limit);
  }
}

/** In-memory registration table for events unit specs. */
export class FakeRegistrations implements RegistrationRepository {
  rows = new Map<string, ReturnType<Registration['snapshot']>>();
  promotions: PromotionRow[] = [];
  /** Shared with FakeUnitOfWork.lockLog to check "candidates selected, then users locked" (R§4). */
  constructor(
    private readonly log: string[] = [],
    private readonly events?: FakeEvents,
  ) {}
  async save(_tx: Tx, r: Registration): Promise<void> {
    this.rows.set(r.snapshot().id, r.snapshot());
  }
  async waitlistHead(_scope: ReadScope, eventId: string, limit: number): Promise<Registration[]> {
    this.log.push(`candidates:${eventId}:${limit}`);
    return [...this.rows.values()]
      .filter((r) => r.eventId === eventId && r.status === 'WAITLISTED')
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
      .map((r) => Registration.restore(r));
  }
  async addPromotions(_tx: Tx, rows: PromotionRow[]): Promise<void> {
    this.promotions.push(...rows);
  }
  async cancelAllActive(_tx: Tx, eventId: string, now: Date): Promise<Array<{ id: string; userId: string }>> {
    const hit = [...this.rows.values()].filter((r) => r.eventId === eventId && r.status !== 'CANCELLED').sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const r of hit) {
      this.rows.set(r.id, { ...r, status: 'CANCELLED', cancelledAt: now, cancelledBy: 'EVENT_CANCELLED', cancelledByUserId: null });
    }
    return hit.map((r) => ({ id: r.id, userId: r.userId }));
  }
  async listOpenOfUser(_scope: ReadScope, userId: string, now: Date, limit: number): Promise<Registration[]> {
    return [...this.rows.values()]
      .filter((r) => {
        const e = this.events?.rows.get(r.eventId);
        return r.userId === userId && r.status !== 'CANCELLED' && !!e && e.status === 'SCHEDULED' && e.startsAt > now;
      })
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((r) => Registration.restore(r));
  }
  async insert(_tx: Tx, r: Registration): Promise<void> {
    this.rows.set(r.snapshot().id, r.snapshot());
  }
  async findActive(_scope: ReadScope, eventId: string, userId: string): Promise<Registration | null> {
    const row = [...this.rows.values()].find((r) => r.eventId === eventId && r.userId === userId && r.status !== 'CANCELLED');
    return row ? Registration.restore(row) : null;
  }
  async findById(_scope: ReadScope, id: string): Promise<Registration | null> {
    const row = this.rows.get(id);
    return row ? Registration.restore(row) : null;
  }
}
