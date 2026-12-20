import { ReadScope } from '../../shared/application/unit-of-work';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { AttendeeRow, EventReads, ListRow, RegistrationStatus, WaitlistRow } from '../application/event-reads';
import { EventSummary } from '../application/event-presenter';
import { EventEntity } from './persistence/event.entity';
import { RegistrationEntity } from './persistence/registration.entity';

interface Named {
  name: string;
  deleted: boolean;
}

/** A deleted user is `name: null, deleted: true`, never the stored placeholder (contracts/api.md:9); a missing row shows ''. */
const shown = (u: Named | undefined): { name: string | null; deleted?: true } =>
  u === undefined ? { name: '' } : u.deleted ? { name: null, deleted: true } : { name: u.name };

/** Read side of the event module through MikroORM entities only (R§20). */
export class PgEventReads implements EventReads {
  async summary(scope: ReadScope, id: string): Promise<EventSummary | null> {
    const em = emOf(scope);
    const e = await em.findOne(EventEntity, id);
    if (!e) return null;
    const organizer = await em.findOne(UserEntity, e.createdBy, { fields: ['name'] });
    return {
      id: e.id,
      title: e.title,
      startsAt: e.startsAt.toISOString(),
      capacity: e.capacity,
      confirmedCount: e.confirmedCount,
      waitlistCount: e.waitlistCount,
      status: e.status,
      organizerName: organizer?.name ?? '',
      version: e.version,
    };
  }

  async summaries(scope: ReadScope, ids: string[]): Promise<Map<string, EventSummary>> {
    const found = new Map<string, EventSummary>();
    if (ids.length === 0) return found;
    const em = emOf(scope);
    const events = await em.find(EventEntity, { id: { $in: [...new Set(ids)] } });
    const organizers = events.length
      ? await em.find(UserEntity, { id: { $in: [...new Set(events.map((e) => e.createdBy))] } }, { fields: ['id', 'name'] })
      : [];
    const nameOf = new Map(organizers.map((u) => [u.id, u.name]));
    for (const e of events) {
      found.set(e.id, {
        id: e.id,
        title: e.title,
        startsAt: e.startsAt.toISOString(),
        capacity: e.capacity,
        confirmedCount: e.confirmedCount,
        waitlistCount: e.waitlistCount,
        status: e.status,
        organizerName: nameOf.get(e.createdBy) ?? '',
        version: e.version,
      });
    }
    return found;
  }

  async upcoming(scope: ReadScope, now: Date, after: { startsAt: string; id: string } | undefined, limit: number): Promise<ListRow[]> {
    const rows = await emOf(scope).find(
      EventEntity,
      {
        status: 'SCHEDULED',
        startsAt: { $gt: now },
        ...(after
          ? { $or: [{ startsAt: { $gt: new Date(after.startsAt) } }, { startsAt: new Date(after.startsAt), id: { $gt: after.id } }] }
          : {}),
      },
      { orderBy: { startsAt: 'asc', id: 'asc' }, limit, fields: ['id', 'title', 'startsAt', 'capacity'] },
    );
    return rows.map((e) => ({ id: e.id, title: e.title, startsAt: e.startsAt.toISOString(), capacity: e.capacity }));
  }

  async attendees(scope: ReadScope, eventId: string, after: { at: string; id: string } | undefined, limit: number): Promise<AttendeeRow[]> {
    const em = emOf(scope);
    const regs = await em.find(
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
    const names = await this.namesOf(scope, regs.map((r) => r.userId));
    return regs.map((r) => ({ ...shown(names.get(r.userId)), confirmedAt: r.confirmedAt!.toISOString(), registrationId: r.id }));
  }

  async waitlist(scope: ReadScope, eventId: string, afterSeq: number | undefined, limit: number): Promise<WaitlistRow[]> {
    const regs = await emOf(scope).find(
      RegistrationEntity,
      { eventId, status: 'WAITLISTED', ...(afterSeq !== undefined ? { seq: { $gt: afterSeq } } : {}) },
      { orderBy: { seq: 'asc' }, limit, fields: ['userId', 'seq'] },
    );
    const names = await this.namesOf(scope, regs.map((r) => r.userId));
    return regs.map((r) => ({ ...shown(names.get(r.userId)), seq: r.seq }));
  }

  waitlistedBefore(scope: ReadScope, eventId: string, seq: number): Promise<number> {
    return emOf(scope).count(RegistrationEntity, { eventId, status: 'WAITLISTED', seq: { $lt: seq } });
  }

  async myRegistration(scope: ReadScope, eventId: string, userId: string): Promise<{ status: RegistrationStatus; seq: number } | null> {
    const r = await emOf(scope).findOne(
      RegistrationEntity,
      { eventId, userId, status: { $ne: 'CANCELLED' } },
      { fields: ['status', 'seq'] },
    );
    return r ? { status: r.status as RegistrationStatus, seq: r.seq } : null;
  }

  async head(scope: ReadScope, eventId: string): Promise<{ version: number; startsAt: string } | null> {
    const e = await emOf(scope).findOne(EventEntity, eventId, { fields: ['version', 'startsAt'] });
    return e ? { version: e.version, startsAt: e.startsAt.toISOString() } : null;
  }

  async userName(scope: ReadScope, userId: string): Promise<string | null> {
    return shown((await this.namesOf(scope, [userId])).get(userId)).name;
  }

  private async namesOf(scope: ReadScope, ids: string[]): Promise<Map<string, Named>> {
    if (!ids.length) return new Map();
    const users = await emOf(scope).find(UserEntity, { id: { $in: [...new Set(ids)] } }, { fields: ['id', 'name', 'status'] });
    return new Map(users.map((u) => [u.id, { name: u.name, deleted: u.status === 'DELETED' }]));
  }
}
