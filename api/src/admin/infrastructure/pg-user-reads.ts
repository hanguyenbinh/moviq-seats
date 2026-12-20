import { FilterQuery, QueryOrderMap } from '@mikro-orm/core';
import { ReadScope } from '../../shared/application/unit-of-work';
import { EventEntity } from '../../events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../identity/infrastructure/persistence/user.entity';
import { emOf } from '../../shared/infrastructure/db/em-of';
import {
  UserDetailRow,
  UserFilters,
  UserListParams,
  UserListRow,
  UserReads,
  UserRegistrationParams,
  UserRegistrationRow,
  UserSort,
} from '../application/user-reads';

/** `\`, `%` and `_` matched literally (Postgres LIKE default escape `\`). */
const likeLiteral = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function where(f: UserFilters): FilterQuery<UserEntity> {
  const and: FilterQuery<UserEntity>[] = [f.status ? { status: f.status } : { status: { $ne: 'DELETED' } }];
  if (f.role) and.push({ role: f.role });
  if (f.createdFrom) and.push({ createdAt: { $gte: f.createdFrom } });
  if (f.createdTo) and.push({ createdAt: { $lt: f.createdTo } });
  if (f.q) {
    const pattern = `%${likeLiteral(f.q)}%`;
    and.push({ $or: [{ name: { $ilike: pattern } }, { email: { $ilike: pattern } }] });
  }
  return { $and: and };
}

/** Every sort ends with `id` (contracts/api.md §Lists). */
const order = (s: UserSort): QueryOrderMap<UserEntity>[] => [{ [s.field]: s.dir }, { id: 'asc' }];

const toRow = (e: UserEntity): UserListRow => ({
  id: e.id,
  name: e.name,
  email: e.email,
  role: e.role,
  status: e.status,
  createdAt: e.createdAt,
});

/** Admin reads of app_user and a user's registrations through MikroORM entities only (R§20). */
export class PgUserReads implements UserReads {
  async list(scope: ReadScope, p: UserListParams): Promise<{ rows: UserListRow[]; total: number }> {
    const [rows, total] = await emOf(scope).findAndCount(UserEntity, where(p), {
      orderBy: order(p.sort),
      limit: p.pageSize,
      offset: (p.page - 1) * p.pageSize,
    });
    return { rows: rows.map(toRow), total };
  }

  async countUpTo(scope: ReadScope, f: UserFilters, limit: number): Promise<number> {
    const rows = await emOf(scope).find(UserEntity, where(f), { fields: ['id'], limit });
    return rows.length;
  }

  async slice(scope: ReadScope, f: UserFilters, sort: UserSort, offset: number, limit: number): Promise<UserListRow[]> {
    const rows = await emOf(scope).find(UserEntity, where(f), { orderBy: order(sort), limit, offset });
    return rows.map(toRow);
  }

  async find(scope: ReadScope, id: string): Promise<UserDetailRow | null> {
    const e = await emOf(scope).findOne(UserEntity, id);
    return e
      ? { ...toRow(e), preferredLocale: e.preferredLocale, mustChangePassword: e.mustChangePassword, detailsVersion: e.detailsVersion }
      : null;
  }

  async registrations(
    scope: ReadScope,
    userId: string,
    p: UserRegistrationParams,
  ): Promise<{ rows: UserRegistrationRow[]; total: number } | null> {
    const em = emOf(scope);
    if (!(await em.findOne(UserEntity, userId, { fields: ['id'] }))) return null;
    const [regs, total] = await em.findAndCount(
      RegistrationEntity,
      { userId, ...(p.status ? { status: p.status } : {}) },
      { orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], limit: p.pageSize, offset: (p.page - 1) * p.pageSize },
    );
    const events = await em.find(EventEntity, { id: { $in: [...new Set(regs.map((r) => r.eventId))] } }, { fields: ['id', 'title'] });
    const titles = new Map(events.map((e) => [e.id, e.title]));
    const rows: UserRegistrationRow[] = [];
    for (const r of regs) {
      const row: UserRegistrationRow = {
        id: r.id,
        eventId: r.eventId,
        eventTitle: titles.get(r.eventId) ?? '',
        status: r.status,
        createdAt: r.createdAt,
      };
      if (r.status === 'WAITLISTED') {
        row.position = 1 + (await em.count(RegistrationEntity, { eventId: r.eventId, status: 'WAITLISTED', seq: { $lt: r.seq } }));
      }
      rows.push(row);
    }
    return { rows, total };
  }
}
