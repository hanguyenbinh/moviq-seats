import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { Event } from '../domain/event';

/** event access (R§20: ORM only, in infrastructure). */
export interface EventRepository {
  insert(tx: Tx, event: Event): Promise<void>;
  findById(scope: ReadScope, id: string): Promise<Event | null>;
  /** Writes the aggregate's counters, next_seq and version; the caller holds the event lock (R§4). */
  update(tx: Tx, event: Event): Promise<void>;
  /** Ids of SCHEDULED, not started events with `waitlist_count > 0 AND confirmed_count < capacity` (sweeper, R§7). */
  needingPromotion(scope: ReadScope, now: Date, limit: number): Promise<string[]>;
}
