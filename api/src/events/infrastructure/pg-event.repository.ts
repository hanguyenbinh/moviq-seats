import { EventRepository } from '../application/event.repository';
import { Event } from '../domain/event';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { EventEntity } from './persistence/event.entity';

const toDomain = (e: EventEntity): Event =>
  Event.restore({
    id: e.id,
    title: e.title,
    startsAt: e.startsAt,
    capacity: e.capacity,
    confirmedCount: e.confirmedCount,
    waitlistCount: e.waitlistCount,
    status: e.status,
    cancelledAt: e.cancelledAt,
    version: e.version,
    detailsVersion: e.detailsVersion,
    nextSeq: e.nextSeq,
    createdBy: e.createdBy,
  });

/** event through MikroORM entities only (R§20). */
export class PgEventRepository implements EventRepository {
  async insert(tx: Tx, event: Event): Promise<void> {
    const em = emOf(tx);
    em.create(EventEntity, event.snapshot());
    await em.flush();
  }

  async findById(scope: ReadScope, id: string): Promise<Event | null> {
    const e = await emOf(scope).findOne(EventEntity, id);
    return e ? toDomain(e) : null;
  }

  async update(tx: Tx, event: Event): Promise<void> {
    const em = emOf(tx);
    const s = event.snapshot();
    const e = await em.findOneOrFail(EventEntity, s.id);
    em.assign(e, {
      title: s.title,
      startsAt: s.startsAt,
      capacity: s.capacity,
      confirmedCount: s.confirmedCount,
      waitlistCount: s.waitlistCount,
      status: s.status,
      cancelledAt: s.cancelledAt,
      version: s.version,
      detailsVersion: s.detailsVersion,
      nextSeq: s.nextSeq,
    });
    await em.flush();
  }

  /**
   * `confirmed_count < capacity` compares two columns; with no raw SQL (R§20) it is checked here on the rows that pass
   * the indexed filter (scheduled, not started, someone waiting). Those rows are few: a waitlist exists only on full events.
   */
  async needingPromotion(scope: ReadScope, now: Date, limit: number): Promise<string[]> {
    const rows = await emOf(scope).find(
      EventEntity,
      { status: 'SCHEDULED', startsAt: { $gt: now }, waitlistCount: { $gt: 0 } },
      { fields: ['id', 'capacity', 'confirmedCount'], orderBy: { id: 'asc' } },
    );
    return rows
      .filter((r) => r.confirmedCount < r.capacity)
      .slice(0, limit)
      .map((r) => r.id);
  }
}
