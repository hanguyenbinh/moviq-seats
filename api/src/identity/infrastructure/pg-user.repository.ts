import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { UserRepository } from '../application/user.repository';
import { User } from '../domain/user';
import { ReadScope, Tx } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { emOf } from '../../shared/infrastructure/db/em-of';
import { UserEntity } from './persistence/user.entity';

/** `\`, `%` and `_` matched literally (Postgres LIKE default escape `\`). */
const likeLiteral = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const toDomain = (e: UserEntity): User =>
  User.restore({
    id: e.id,
    name: e.name,
    email: e.email,
    passwordHash: e.passwordHash,
    role: e.role,
    status: e.status,
    tokenVersion: e.tokenVersion,
    mustChangePassword: e.mustChangePassword,
    preferredLocale: e.preferredLocale,
    detailsVersion: e.detailsVersion,
    version: e.version,
    deletedAt: e.deletedAt,
  });

/** app_user through MikroORM entities only (R§20). Writes flush with the unit of work's commit. */
export class PgUserRepository implements UserRepository {
  async findByEmail(scope: ReadScope, email: string): Promise<User | null> {
    // Case-insensitive equality without SQL: ILIKE on the literal (wildcards escaped).
    const e = await emOf(scope).findOne(UserEntity, { email: { $ilike: likeLiteral(email.trim()) } });
    return e ? toDomain(e) : null;
  }

  async findById(scope: ReadScope, id: string): Promise<User | null> {
    const e = await emOf(scope).findOne(UserEntity, id);
    return e ? toDomain(e) : null;
  }

  async insert(tx: Tx, user: User): Promise<void> {
    const em = emOf(tx);
    const { deletedAt: _d, ...s } = user.snapshot();
    em.create(UserEntity, s);
    try {
      // Flushed here so the unique index on lower(email) answers as EMAIL_TAKEN, not as a 500 at commit.
      await em.flush();
    } catch (e) {
      if (e instanceof UniqueConstraintViolationException) throw new DomainError('EMAIL_TAKEN');
      throw e;
    }
  }

  async save(tx: Tx, user: User): Promise<void> {
    const em = emOf(tx);
    const s = user.snapshot();
    const e = await em.findOneOrFail(UserEntity, s.id);
    em.assign(e, {
      name: s.name,
      email: s.email,
      passwordHash: s.passwordHash,
      role: s.role,
      status: s.status,
      tokenVersion: s.tokenVersion,
      mustChangePassword: s.mustChangePassword,
      preferredLocale: s.preferredLocale,
      detailsVersion: s.detailsVersion,
      version: s.version,
      deletedAt: s.deletedAt,
    });
    try {
      // Flushed here so a changed email answers EMAIL_TAKEN, not a 500 at commit.
      await em.flush();
    } catch (err) {
      if (err instanceof UniqueConstraintViolationException) throw new DomainError('EMAIL_TAKEN');
      throw err;
    }
  }

  async adminIds(scope: ReadScope): Promise<string[]> {
    const rows = await emOf(scope).find(UserEntity, { role: 'ADMIN' }, { fields: ['id'], orderBy: { id: 'asc' } });
    return rows.map((r) => r.id);
  }
}
