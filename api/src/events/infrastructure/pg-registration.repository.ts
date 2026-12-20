import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { PromotionRow, RegistrationRepository } from '../application/registration.repository';
import { Registration } from '../domain/registration';
import { PromotionEntity } from './persistence/promotion.entity';
import { RegistrationEntity } from './persistence/registration.entity';

const toDomain = (e: RegistrationEntity): Registration =>
  Registration.restore({
    id: e.id,
    eventId: e.eventId,
    userId: e.userId,
    status: e.status,
    seq: e.seq,
    confirmedAt: e.confirmedAt,
    cancelledAt: e.cancelledAt,
    cancelledBy: e.cancelledBy,
    cancelledByUserId: e.cancelledByUserId,
  });

/** registration through MikroORM entities only (R§20). */
export class PgRegistrationRepository implements RegistrationRepository {
  async insert(tx: Tx, registration: Registration): Promise<void> {
    const em = emOf(tx);
    em.create(RegistrationEntity, registration.snapshot());
    await em.flush();
  }

  async findActive(scope: ReadScope, eventId: string, userId: string): Promise<Registration | null> {
    const e = await emOf(scope).findOne(RegistrationEntity, { eventId, userId, status: { $ne: 'CANCELLED' } });
    return e ? toDomain(e) : null;
  }

  async findById(scope: ReadScope, id: string): Promise<Registration | null> {
    const e = await emOf(scope).findOne(RegistrationEntity, id);
    return e ? toDomain(e) : null;
  }

  async save(tx: Tx, registration: Registration): Promise<void> {
    const em = emOf(tx);
    const s = registration.snapshot();
    const row = await em.findOneOrFail(RegistrationEntity, s.id);
    em.assign(row, {
      status: s.status,
      confirmedAt: s.confirmedAt,
      cancelledAt: s.cancelledAt,
      cancelledBy: s.cancelledBy ?? null,
      cancelledByUserId: s.cancelledByUserId ?? null,
    });
    await em.flush();
  }

  async waitlistHead(scope: ReadScope, eventId: string, limit: number): Promise<Registration[]> {
    const rows = await emOf(scope).find(RegistrationEntity, { eventId, status: 'WAITLISTED' }, { orderBy: { seq: 'asc' }, limit });
    return rows.map(toDomain);
  }

  async cancelAllActive(tx: Tx, eventId: string, now: Date): Promise<Array<{ id: string; userId: string }>> {
    const em = emOf(tx);
    const where = { eventId, status: { $ne: 'CANCELLED' as const } };
    // The caller holds the event lock, and registration rows change only under it: the rows read here are the rows updated.
    const rows = await em.find(RegistrationEntity, where, { fields: ['id', 'userId'], orderBy: { id: 'asc' } });
    if (rows.length === 0) return [];
    await em.nativeUpdate(RegistrationEntity, where, {
      status: 'CANCELLED',
      cancelledAt: now,
      cancelledBy: 'EVENT_CANCELLED',
      cancelledByUserId: null,
      updatedAt: now,
    });
    return rows.map((r) => ({ id: r.id, userId: r.userId }));
  }

  async listOpenOfUser(scope: ReadScope, userId: string, now: Date, limit: number): Promise<Registration[]> {
    const rows = await emOf(scope)
      .createQueryBuilder(RegistrationEntity, 'r')
      .select('r.*')
      .join('r.eventId', 'e')
      .where({ 'r.userId': userId, 'r.status': { $ne: 'CANCELLED' }, 'e.startsAt': { $gt: now }, 'e.status': 'SCHEDULED' })
      .orderBy({ 'r.id': 'asc' })
      .limit(limit)
      .getResultList();
    return rows.map(toDomain);
  }

  async addPromotions(tx: Tx, rows: PromotionRow[]): Promise<void> {
    const em = emOf(tx);
    for (const r of rows) em.create(PromotionEntity, r);
    await em.flush();
  }
}
