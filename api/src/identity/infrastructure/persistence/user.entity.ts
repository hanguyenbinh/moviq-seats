import { Entity, Enum, Index, OptionalProps, PrimaryKey, Property } from '@mikro-orm/core';

export type UserRole = 'USER' | 'ADMIN';
export type UserStatus = 'ACTIVE' | 'DISABLED' | 'DELETED';

/** Table app_user (data-model.md). Unique lower(email) and trigram indexes are raw expressions (init migration, R§20). */
@Entity({ tableName: 'app_user' })
@Index({
  name: 'app_user_email_lower_unique',
  expression: 'create unique index "app_user_email_lower_unique" on "app_user" (lower("email"))',
})
@Index({ name: 'app_user_name_trgm', expression: 'create index "app_user_name_trgm" on "app_user" using gin ("name" gin_trgm_ops)' })
@Index({
  name: 'app_user_email_trgm',
  expression: 'create index "app_user_email_trgm" on "app_user" using gin (lower("email") gin_trgm_ops)',
})
@Index({ properties: ['role', 'status'] })
@Index({ properties: ['status', 'createdAt', 'id'] })
export class UserEntity {
  [OptionalProps]?: 'role' | 'status' | 'tokenVersion' | 'mustChangePassword' | 'detailsVersion' | 'version' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id!: string;

  @Property({ type: 'text' })
  name!: string;

  @Property({ type: 'text' })
  email!: string;

  @Property({ type: 'text' })
  passwordHash!: string;

  @Enum({ items: ['USER', 'ADMIN'], type: 'text', default: 'USER' })
  role: UserRole = 'USER';

  @Enum({ items: ['ACTIVE', 'DISABLED', 'DELETED'], type: 'text', default: 'ACTIVE' })
  status: UserStatus = 'ACTIVE';

  @Property({ type: 'integer', default: 1 })
  tokenVersion = 1;

  @Property({ type: 'boolean', default: false })
  mustChangePassword = false;

  @Property({ type: 'text', nullable: true })
  preferredLocale: 'en' | 'vi' | null = null;

  @Property({ type: 'integer', default: 1 })
  detailsVersion = 1;

  @Property({ type: 'integer', default: 1 })
  version = 1;

  @Property({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null = null;

  @Property({ type: 'timestamptz', defaultRaw: 'now()' })
  createdAt: Date = new Date();

  @Property({ type: 'timestamptz', defaultRaw: 'now()', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
