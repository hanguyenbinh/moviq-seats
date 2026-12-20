import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { Registration } from '../domain/registration';

/** registration access (R§20: ORM only, in infrastructure). */
export interface RegistrationRepository {
  insert(tx: Tx, registration: Registration): Promise<void>;
  /** The user's non-cancelled spot on the event (at most one: partial unique index). */
  findActive(scope: ReadScope, eventId: string, userId: string): Promise<Registration | null>;
  findById(scope: ReadScope, id: string): Promise<Registration | null>;
  /** Writes status, confirmed_at and the cancel columns; the caller holds the event lock (R§4). */
  save(tx: Tx, registration: Registration): Promise<void>;
  /** WAITLISTED rows of the event by seq, at most `limit` (promotion candidates, R§6). */
  waitlistHead(scope: ReadScope, eventId: string, limit: number): Promise<Registration[]>;
  addPromotions(tx: Tx, rows: PromotionRow[]): Promise<void>;
  /**
   * Cancel event (R§6): every CONFIRMED / WAITLISTED row of the event becomes CANCELLED by `EVENT_CANCELLED` at `now`;
   * returns the rows it changed (id, user), by id. The caller holds the event lock (R§4).
   */
  cancelAllActive(tx: Tx, eventId: string, now: Date): Promise<Array<{ id: string; userId: string }>>;
  /**
   * The user's CONFIRMED / WAITLISTED rows on SCHEDULED events that start after `now`, ordered by id, at most `limit`
   * (user-deletion consumer, R§7).
   */
  listOpenOfUser(scope: ReadScope, userId: string, now: Date, limit: number): Promise<Registration[]>;
}

export type PromotionReason = 'CANCEL' | 'ADMIN_REMOVE' | 'USER_DELETED' | 'CAPACITY_INCREASE' | 'SWEEPER';

/** data-model.md promotion: `freed_by_registration_id` null only for CAPACITY_INCREASE and SWEEPER. */
export interface PromotionRow {
  id: string;
  eventId: string;
  registrationId: string;
  freedByRegistrationId: string | null;
  reason: PromotionReason;
}
