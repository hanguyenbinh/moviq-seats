import { ReadScope } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { ManageAttendeeRow, ManagePromotionRow, ManageReads, ManageUser, ManageWaitlistRow } from '../application/manage-reads';
import { EventEntity } from './persistence/event.entity';
import { PromotionEntity } from './persistence/promotion.entity';
import { RegistrationEntity } from './persistence/registration.entity';

/** Organizer-view reads through MikroORM entities only (R§20). */
export class PgManageReads implements ManageReads {
  async organizerOf(scope: ReadScope, eventId: string): Promise<string | null> {
    const e = await emOf(scope).findOne(EventEntity, eventId, { fields: ['createdBy'] });
    return e ? e.createdBy : null;
  }

  async attendees(scope: ReadScope, eventId: string, after: { at: string; id: string } | undefined, limit: number): Promise<ManageAttendeeRow[]> {
    const regs = await emOf(scope).find(
      RegistrationEntity,
      {
        eventId,
        status: 'CONFIRMED',
        ...(after
          ? { $or: [{ confirmedAt: { $gt: new Date(after.at) } }, { confirmedAt: new Date(after.at), id: { $gt: after.id } }] }
          : {}),
      },
      { orderBy: { confirmedAt: 'asc', id: 'asc' }, limit, fields: ['id', 'userId', 'confirmedAt'] },
    );
    const users = await this.usersOf(scope, regs.map((r) => r.userId));
    return regs.map((r) => ({ registrationId: r.id, confirmedAt: r.confirmedAt!.toISOString(), user: users.get(r.userId)! }));
  }

  async waitlist(scope: ReadScope, eventId: string, afterSeq: number | undefined, limit: number): Promise<ManageWaitlistRow[]> {
    const regs = await emOf(scope).find(
      RegistrationEntity,
      { eventId, status: 'WAITLISTED', ...(afterSeq !== undefined ? { seq: { $gt: afterSeq } } : {}) },
      { orderBy: { seq: 'asc' }, limit, fields: ['id', 'userId', 'seq'] },
    );
    const users = await this.usersOf(scope, regs.map((r) => r.userId));
    return regs.map((r) => ({ registrationId: r.id, seq: r.seq, user: users.get(r.userId)! }));
  }

  async promotions(scope: ReadScope, eventId: string, afterId: string | undefined, limit: number): Promise<ManagePromotionRow[]> {
    const em = emOf(scope);
    const promos = await em.find(
      PromotionEntity,
      { eventId, ...(afterId !== undefined ? { id: { $lt: afterId } } : {}) },
      { orderBy: { id: 'desc' }, limit },
    );
    const regs = await em.find(RegistrationEntity, { id: { $in: promos.map((p) => p.registrationId) } }, { fields: ['id', 'userId'] });
    const userOf = new Map(regs.map((r) => [r.id, r.userId]));
    // `promotion.registration_id` and `registration.user_id` are foreign keys, so every lookup below hits.
    const users = await this.usersOf(scope, [...new Set(userOf.values())]);
    return promos.map((p) => ({
      promotionId: p.id,
      registrationId: p.registrationId,
      reason: p.reason,
      createdAt: p.createdAt.toISOString(),
      user: users.get(userOf.get(p.registrationId)!)!,
    }));
  }

  private async usersOf(scope: ReadScope, ids: string[]): Promise<Map<string, ManageUser>> {
    if (!ids.length) return new Map();
    const rows = await emOf(scope).find(UserEntity, { id: { $in: [...new Set(ids)] } }, { fields: ['id', 'name', 'email', 'status'] });
    return new Map(rows.map((u) => [u.id, { name: u.name, email: u.email, deleted: u.status === 'DELETED' }]));
  }
}
