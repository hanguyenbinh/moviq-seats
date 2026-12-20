import { Migration } from '@mikro-orm/migrations';

/**
 * Initial schema (R§16, R§20). Generated from the entities with `migration:create --initial`; the extras at the end
 * of `up` (pg_trgm, expression and partial indexes, the audit trigger) are added by hand — the only SQL in the project.
 */
export class Migration20261219000000_init extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table "idempotency_key" ("user_id" uuid not null, "key" text not null, "method" text not null, "route" text not null, "request_hash" text not null, "status" text check ("status" in ('IN_PROGRESS', 'COMPLETED')) not null, "lease_token" uuid not null, "locked_until" timestamptz not null, "response_status" int null, "response_body" jsonb null, "created_at" timestamptz not null default now(), "expires_at" timestamptz not null, constraint "idempotency_key_pkey" primary key ("user_id", "key"));`);
    this.addSql(`create index "idempotency_key_expires_at_index" on "idempotency_key" ("expires_at");`);

    this.addSql(`create table "job_lease" ("job" text not null, "owner" text null, "lease_token" uuid null, "expires_at" timestamptz not null default '1970-01-01 00:00:00+00'::timestamptz, constraint "job_lease_pkey" primary key ("job"));`);

    this.addSql(`create table "outbox_event" ("id" bigserial primary key, "aggregate_type" text not null, "aggregate_id" text not null, "type" text not null, "payload" jsonb not null, "occurred_at" timestamptz not null, "pending_deliveries" int not null, "done_at" timestamptz null, constraint outbox_event_done_check check ((done_at is not null) = (pending_deliveries = 0)), constraint outbox_event_pending_check check (pending_deliveries >= 0));`);
    this.addSql(`create index "outbox_event_done_at_index" on "outbox_event" ("done_at");`);

    this.addSql(`create table "outbox_delivery" ("outbox_id" bigint not null, "consumer" text not null, "attempts" int not null default 0, "available_at" timestamptz not null, "lease_token" uuid null, "last_error" text null, "first_failed_at" timestamptz null, "delivered_at" timestamptz null, "dead_at" timestamptz null, constraint "outbox_delivery_pkey" primary key ("outbox_id", "consumer"));`);
    this.addSql(`create index "outbox_delivery_consumer_delivered_at_index" on "outbox_delivery" ("consumer", "delivered_at");`);

    this.addSql(`create table "inbox" ("consumer" text not null, "outbox_id" bigint not null, "processed_at" timestamptz not null default now(), constraint "inbox_pkey" primary key ("consumer", "outbox_id"));`);

    this.addSql(`create table "app_user" ("id" uuid not null, "name" text not null, "email" text not null, "password_hash" text not null, "role" text check ("role" in ('USER', 'ADMIN')) not null default 'USER', "status" text check ("status" in ('ACTIVE', 'DISABLED', 'DELETED')) not null default 'ACTIVE', "token_version" int not null default 1, "must_change_password" boolean not null default false, "preferred_locale" text null, "details_version" int not null default 1, "version" int not null default 1, "deleted_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), constraint "app_user_pkey" primary key ("id"));`);
    this.addSql(`create index "app_user_status_created_at_id_index" on "app_user" ("status", "created_at", "id");`);
    this.addSql(`create index "app_user_role_status_index" on "app_user" ("role", "status");`);

    this.addSql(`create table "event" ("id" uuid not null, "title" text not null, "starts_at" timestamptz not null, "capacity" int not null, "confirmed_count" int not null default 0, "waitlist_count" int not null default 0, "status" text check ("status" in ('SCHEDULED', 'CANCELLED')) not null default 'SCHEDULED', "cancelled_at" timestamptz null, "version" int not null default 1, "details_version" int not null default 1, "next_seq" bigint not null default 1, "created_by" uuid not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), constraint "event_pkey" primary key ("id"), constraint event_waitlist_count_check check (waitlist_count >= 0), constraint event_confirmed_count_check check (confirmed_count >= 0 and confirmed_count <= capacity), constraint event_capacity_check check (capacity >= 1 and capacity <= 100000));`);
    this.addSql(`create index "event_created_by_index" on "event" ("created_by");`);
    this.addSql(`create index "event_status_starts_at_id_index" on "event" ("status", "starts_at", "id");`);

    this.addSql(`create table "registration" ("id" uuid not null, "event_id" uuid not null, "user_id" uuid not null, "status" text check ("status" in ('CONFIRMED', 'WAITLISTED', 'CANCELLED')) not null, "seq" bigint not null, "confirmed_at" timestamptz null, "cancelled_at" timestamptz null, "cancelled_by" text check ("cancelled_by" in ('SELF', 'ADMIN', 'EVENT_CANCELLED', 'USER_DELETED')) null, "cancelled_by_user_id" uuid null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), constraint "registration_pkey" primary key ("id"));`);
    this.addSql(`create index "registration_created_at_index" on "registration" ("created_at");`);
    this.addSql(`create index "registration_user_id_status_index" on "registration" ("user_id", "status");`);
    this.addSql(`create index "registration_event_id_status_seq_index" on "registration" ("event_id", "status", "seq");`);
    this.addSql(`alter table "registration" add constraint "registration_event_id_seq_unique" unique ("event_id", "seq");`);

    this.addSql(`create table "promotion" ("id" uuid not null, "event_id" uuid not null, "registration_id" uuid not null, "freed_by_registration_id" uuid null, "reason" text check ("reason" in ('CANCEL', 'ADMIN_REMOVE', 'USER_DELETED', 'CAPACITY_INCREASE', 'SWEEPER')) not null, "created_at" timestamptz not null default now(), constraint "promotion_pkey" primary key ("id"));`);
    this.addSql(`create index "promotion_event_id_created_at_id_index" on "promotion" ("event_id", "created_at", "id");`);

    this.addSql(`create table "notification" ("id" uuid not null, "user_id" uuid not null, "event_id" uuid null, "kind" text check ("kind" in ('CONFIRMED', 'WAITLISTED', 'PROMOTED', 'REMOVED_BY_ADMIN', 'EVENT_CANCELLED')) not null, "message_key" text not null, "params" jsonb not null, "occurred_at" timestamptz not null, "created_at" timestamptz not null default now(), "read_at" timestamptz null, constraint "notification_pkey" primary key ("id"));`);
    this.addSql(`create index "notification_created_at_index" on "notification" ("created_at");`);

    this.addSql(`create table "admin_audit" ("id" uuid not null, "actor_id" uuid not null, "action" text not null, "target_type" text not null, "target_id" text null, "before" jsonb null, "after" jsonb null, "request_id" text not null, "created_at" timestamptz not null default now(), constraint "admin_audit_pkey" primary key ("id"));`);
    this.addSql(`create index "admin_audit_target_type_target_id_index" on "admin_audit" ("target_type", "target_id");`);
    this.addSql(`create index "admin_audit_actor_id_created_at_index" on "admin_audit" ("actor_id", "created_at");`);
    this.addSql(`create index "admin_audit_created_at_id_index" on "admin_audit" ("created_at", "id");`);

    this.addSql(`alter table "outbox_delivery" add constraint "outbox_delivery_outbox_id_foreign" foreign key ("outbox_id") references "outbox_event" ("id") on update cascade on delete cascade;`);

    this.addSql(`alter table "inbox" add constraint "inbox_outbox_id_foreign" foreign key ("outbox_id") references "outbox_event" ("id") on update cascade on delete cascade;`);

    this.addSql(`alter table "event" add constraint "event_created_by_foreign" foreign key ("created_by") references "app_user" ("id") on update cascade;`);

    this.addSql(`alter table "registration" add constraint "registration_event_id_foreign" foreign key ("event_id") references "event" ("id") on update cascade;`);
    this.addSql(`alter table "registration" add constraint "registration_user_id_foreign" foreign key ("user_id") references "app_user" ("id") on update cascade;`);

    this.addSql(`alter table "promotion" add constraint "promotion_event_id_foreign" foreign key ("event_id") references "event" ("id") on update cascade;`);
    this.addSql(`alter table "promotion" add constraint "promotion_registration_id_foreign" foreign key ("registration_id") references "registration" ("id") on update cascade;`);
    this.addSql(`alter table "promotion" add constraint "promotion_freed_by_registration_id_foreign" foreign key ("freed_by_registration_id") references "registration" ("id") on update cascade on delete set null;`);

    this.addSql(`alter table "notification" add constraint "notification_user_id_foreign" foreign key ("user_id") references "app_user" ("id") on update cascade;`);
    this.addSql(`alter table "notification" add constraint "notification_event_id_foreign" foreign key ("event_id") references "event" ("id") on update cascade on delete set null;`);

    this.addSql(`alter table "admin_audit" add constraint "admin_audit_actor_id_foreign" foreign key ("actor_id") references "app_user" ("id") on update cascade;`);

    // Extras the entity decorators cannot express (R§20): the only hand-written SQL in the project.
    this.addSql(`create extension if not exists pg_trgm;`);
    this.addSql(`create unique index "app_user_email_lower_unique" on "app_user" (lower("email"));`);
    this.addSql(`create index "app_user_name_trgm" on "app_user" using gin ("name" gin_trgm_ops);`);
    this.addSql(`create index "app_user_email_trgm" on "app_user" using gin (lower("email") gin_trgm_ops);`);
    this.addSql(`create index "event_title_trgm" on "event" using gin ("title" gin_trgm_ops);`);
    this.addSql(
      `create index "event_sweeper_partial" on "event" ("id") where waitlist_count > 0 and confirmed_count < capacity;`,
    );
    this.addSql(
      `create unique index "registration_active_unique" on "registration" ("event_id", "user_id") where status <> 'CANCELLED';`,
    );
    this.addSql(
      `create index "notification_user_occurred_index" on "notification" ("user_id", "occurred_at" desc, "id" desc);`,
    );
    this.addSql(`create index "notification_unread_partial" on "notification" ("user_id") where read_at is null;`);
    this.addSql(
      `create index "outbox_delivery_pending_partial" on "outbox_delivery" ("consumer", "available_at", "outbox_id") where delivered_at is null and dead_at is null;`,
    );
    this.addSql(`create index "outbox_delivery_dead_partial" on "outbox_delivery" ("dead_at") where dead_at is not null;`);
    this.addSql(`create or replace function admin_audit_no_change() returns trigger language plpgsql as $$
begin
  raise exception 'admin_audit_no_change: admin_audit is append-only';
end;
$$;`);
    this.addSql(
      `create trigger "admin_audit_no_change" before update or delete on "admin_audit" for each row execute function admin_audit_no_change();`,
    );
  }

  override async down(): Promise<void> {
    for (const table of [
      'admin_audit',
      'notification',
      'promotion',
      'registration',
      'event',
      'app_user',
      'inbox',
      'outbox_delivery',
      'outbox_event',
      'job_lease',
      'idempotency_key',
    ]) {
      this.addSql(`drop table if exists "${table}" cascade;`);
    }
    this.addSql(`drop function if exists admin_audit_no_change();`);
  }
}
