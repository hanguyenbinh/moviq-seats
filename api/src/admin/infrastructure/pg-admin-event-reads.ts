import { EntityManager, FilterQuery, QueryOrderMap } from '@mikro-orm/core';
import { ReadScope } from '../../shared/application/unit-of-work';
import { EventEntity } from '../../events/infrastructure/persistence/event.entity';
import { PromotionEntity } from '../../events/infrastructure/persistence/promotion.entity';
import { RegistrationEntity } from '../../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { emOf } from '../../shared/infrastructure/db/em-of';
import {
  AdminEventReads,
  EventDetailRow,
  EventFilters,
  EventListParams,
  EventListRow,
  EventRegistrationFilters,
  EventRegistrationParams,
  EventRegistrationRow,
  EventSort,
  PromotionRowRead,
  UserNameRead,
} from '../application/event-reads';

/** `\`, `%` and `_` matched literally (Postgres LIKE default escape `\`). */
const likeLiteral = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function where(f: EventFilters, now: Date): FilterQuery<EventEntity> {
  const and: FilterQuery<EventEntity>[] = [];
  if (f.q) and.push({ title: { $ilike: `%${likeLiteral(f.q)}%` } });
  if (f.status === 'upcoming') and.push({ status: 'SCHEDULED', startsAt: { $gt: now } });
  if (f.status === 'past') and.push({ status: 'SCHEDULED', startsAt: { $lte: now } });
  if (f.status === 'cancelled') and.push({ status: 'CANCELLED' });
  if (f.from) and.push({ startsAt: { $gte: f.from } });
  if (f.to) and.push({ startsAt: { $lt: f.to } });
  if (f.organizerId) and.push({ createdBy: f.organizerId });
  if (f.hasWaitlist !== undefined) and.push({ waitlistCount: f.hasWaitlist ? { $gt: 0 } : 0 });
  return and.length ? { $and: and } : {};
}

/** Every sort ends with `id` (contracts/api.md §Lists). */
const order = (s: EventSort): QueryOrderMap<EventEntity>[] => [{ [s.field]: s.dir }, { id: 'asc' }];

/**
 * `full` and `fillRate` compare two columns (`confirmed_count`, `capacity`); with no raw SQL (R§20) they are decided here on
 * the rows that pass the other filters (the same way `needingPromotion` does).
 */
const inMemory = (f: EventFilters, s: EventSort): boolean => f.full !== undefined || s.field === 'fillRate';

function compare(s: EventSort): (a: EventEntity, b: EventEntity) => number {
  const sign = s.dir === 'asc' ? 1 : -1;
  const key = (e: EventEntity): number | string => {
    if (s.field === 'title') return e.title;
    return (s.field === 'startsAt' ? e.startsAt : e.createdAt).getTime();
  };
  return (a, b) => {
    let c: number;
    if (s.field === 'fillRate') c = a.confirmedCount * b.capacity - b.confirmedCount * a.capacity;
    else {
      const [x, y] = [key(a), key(b)];
      c = x < y ? -1 : x > y ? 1 : 0;
    }
    // Ids are unique, so the tie-break never compares equal.
    return c !== 0 ? sign * c : a.id < b.id ? -1 : 1;
  };
}

/** Admin reads of events, their registrations and promotions through MikroORM entities only (R§20). */
export class PgAdminEventReads implements AdminEventReads {
  /** The in-memory result of one scope (a CSV export asks for every batch of the same list). */
  private readonly memo = new WeakMap<ReadScope, { key: string; rows: EventEntity[] }>();

  private async ordered(scope: ReadScope, f: EventFilters, s: EventSort, now: Date): Promise<EventEntity[]> {
    const key = JSON.stringify([f, s, now.getTime()]);
    const hit = this.memo.get(scope);
    if (hit?.key === key) return hit.rows;
    const rows = await emOf(scope).find(EventEntity, where(f, now));
    const kept = f.full === undefined ? rows : rows.filter((e) => e.confirmedCount >= e.capacity === f.full);
    kept.sort(compare(s));
    this.memo.set(scope, { key, rows: kept });
    return kept;
  }

  private async toRows(em: EntityManager, events: EventEntity[]): Promise<EventListRow[]> {
    // `event.created_by` is a foreign key: every organizer row exists (users are soft-deleted, FR-018).
    const organizers = await this.names(em, [...new Set(events.map((e) => e.createdBy))]);
    return events.map((e) => ({
      id: e.id,
      title: e.title,
      startsAt: e.startsAt,
      capacity: e.capacity,
      confirmedCount: e.confirmedCount,
      waitlistCount: e.waitlistCount,
      status: e.status,
      organizerId: e.createdBy,
      organizerName: organizers.get(e.createdBy)!.status === 'DELETED' ? null : organizers.get(e.createdBy)!.name,
      createdAt: e.createdAt,
    }));
  }

  private async names(em: EntityManager, ids: string[]): Promise<Map<string, UserNameRead>> {
    if (ids.length === 0) return new Map();
    const users = await em.find(UserEntity, { id: { $in: ids } }, { fields: ['id', 'name', 'status'] });
    return new Map(users.map((u) => [u.id, { name: u.name, status: u.status }]));
  }

  async list(scope: ReadScope, p: EventListParams, now: Date): Promise<{ rows: EventListRow[]; total: number }> {
    const em = emOf(scope);
    const offset = (p.page - 1) * p.pageSize;
    if (inMemory(p.filters, p.sort)) {
      const all = await this.ordered(scope, p.filters, p.sort, now);
      return { rows: await this.toRows(em, all.slice(offset, offset + p.pageSize)), total: all.length };
    }
    const [events, total] = await em.findAndCount(EventEntity, where(p.filters, now), { orderBy: order(p.sort), limit: p.pageSize, offset });
    return { rows: await this.toRows(em, events), total };
  }

  async countUpTo(scope: ReadScope, f: EventFilters, now: Date, limit: number): Promise<number> {
    if (f.full !== undefined) return Math.min((await this.ordered(scope, f, { field: 'startsAt', dir: 'asc' }, now)).length, limit);
    const rows = await emOf(scope).find(EventEntity, where(f, now), { fields: ['id'], limit });
    return rows.length;
  }

  async slice(scope: ReadScope, f: EventFilters, sort: EventSort, now: Date, offset: number, limit: number): Promise<EventListRow[]> {
    const em = emOf(scope);
    if (inMemory(f, sort)) return this.toRows(em, (await this.ordered(scope, f, sort, now)).slice(offset, offset + limit));
    return this.toRows(em, await em.find(EventEntity, where(f, now), { orderBy: order(sort), limit, offset }));
  }

  async find(scope: ReadScope, id: string): Promise<EventDetailRow | null> {
    const em = emOf(scope);
    const e = await em.findOne(EventEntity, id);
    if (!e) return null;
    const [row] = await this.toRows(em, [e]);
    return { ...row, version: e.version, detailsVersion: e.detailsVersion };
  }

  private registrationWhere(eventId: string, f: EventRegistrationFilters): FilterQuery<RegistrationEntity> {
    const and: FilterQuery<RegistrationEntity>[] = [{ eventId }];
    if (f.status) and.push({ status: f.status });
    if (f.q) {
      const pattern = `%${likeLiteral(f.q)}%`;
      and.push({ userId: { $or: [{ name: { $ilike: pattern } }, { email: { $ilike: pattern } }] } } as unknown as FilterQuery<RegistrationEntity>);
    }
    return { $and: and };
  }

  private async registrationRows(em: EntityManager, regs: RegistrationEntity[], withPosition: boolean): Promise<EventRegistrationRow[]> {
    const users = await em.find(
      UserEntity,
      { id: { $in: [...new Set(regs.map((r) => r.userId))] } },
      { fields: ['id', 'name', 'email', 'status'] },
    );
    const byId = new Map(users.map((u) => [u.id, u]));
    const rows: EventRegistrationRow[] = [];
    for (const r of regs) {
      const u = byId.get(r.userId)!; // `registration.user_id` is a foreign key
      const row: EventRegistrationRow = {
        id: r.id,
        userId: r.userId,
        name: u.name,
        email: u.email,
        userStatus: u.status,
        status: r.status,
        createdAt: r.createdAt,
      };
      if (withPosition && r.status === 'WAITLISTED') {
        row.position = 1 + (await em.count(RegistrationEntity, { eventId: r.eventId, status: 'WAITLISTED', seq: { $lt: r.seq } }));
      }
      rows.push(row);
    }
    return rows;
  }

  async registrations(
    scope: ReadScope,
    eventId: string,
    p: EventRegistrationParams,
  ): Promise<{ rows: EventRegistrationRow[]; total: number } | null> {
    const em = emOf(scope);
    if (!(await em.findOne(EventEntity, eventId, { fields: ['id'] }))) return null;
    const [regs, total] = await em.findAndCount(RegistrationEntity, this.registrationWhere(eventId, p), {
      orderBy: [{ seq: 'asc' }, { id: 'asc' }],
      limit: p.pageSize,
      offset: (p.page - 1) * p.pageSize,
    });
    return { rows: await this.registrationRows(em, regs, true), total };
  }

  async countRegistrationsUpTo(scope: ReadScope, eventId: string, f: EventRegistrationFilters, limit: number): Promise<number | null> {
    const em = emOf(scope);
    if (!(await em.findOne(EventEntity, eventId, { fields: ['id'] }))) return null;
    return (await em.find(RegistrationEntity, this.registrationWhere(eventId, f), { fields: ['id'], limit })).length;
  }

  async sliceRegistrations(scope: ReadScope, eventId: string, f: EventRegistrationFilters, offset: number, limit: number): Promise<EventRegistrationRow[]> {
    const em = emOf(scope);
    const regs = await em.find(RegistrationEntity, this.registrationWhere(eventId, f), { orderBy: [{ seq: 'asc' }, { id: 'asc' }], limit, offset });
    return this.registrationRows(em, regs, false);
  }

  async promotions(
    scope: ReadScope,
    eventId: string,
    p: { page: number; pageSize: number },
  ): Promise<{ rows: PromotionRowRead[]; total: number } | null> {
    const em = emOf(scope);
    if (!(await em.findOne(EventEntity, eventId, { fields: ['id'] }))) return null;
    const [promos, total] = await em.findAndCount(PromotionEntity, { eventId }, {
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      limit: p.pageSize,
      offset: (p.page - 1) * p.pageSize,
    });
    const regs = await em.find(RegistrationEntity, { id: { $in: promos.map((x) => x.registrationId) } }, { fields: ['id', 'userId'] });
    const userOf = new Map(regs.map((r) => [r.id, r.userId]));
    const names = await this.names(em, [...new Set(regs.map((r) => r.userId))]);
    return {
      rows: promos.map((x) => {
        const n = names.get(userOf.get(x.registrationId)!)!; // `promotion.registration_id` and `registration.user_id` are foreign keys
        return {
          registrationId: x.registrationId,
          name: n.name,
          userStatus: n.status,
          reason: x.reason,
          createdAt: x.createdAt,
        };
      }),
      total,
    };
  }

  userNames(scope: ReadScope, ids: string[]): Promise<Map<string, UserNameRead>> {
    return this.names(emOf(scope), ids);
  }

  async waitlistPosition(scope: ReadScope, eventId: string, seq: number): Promise<number> {
    return 1 + (await emOf(scope).count(RegistrationEntity, { eventId, status: 'WAITLISTED', seq: { $lt: seq } }));
  }
}
