# Data model: Seats (001-seats-app)

PostgreSQL 16 (+ `pg_trgm`). Ids UUIDv7 unless noted. Times `timestamptz` (UTC). Every table has `created_at`; mutable
tables have `updated_at`. Business data is never hard-deleted (FR-018). Rules come from `research.md` (R§n).
One migration creates all of this: `api/src/shared/infrastructure/migrations/Migration20261219000000_init.ts`,
generated from the entities; raw SQL exists only in migration files (R§20, user 2026-12-19).

## app_user
| Column | Type | Rule |
|---|---|---|
| id | uuid pk | |
| name | text not null | 1–100 chars, trimmed |
| email | text not null | ≤ 254 chars, basic RFC 5322; unique index `lower(email)` |
| password_hash | text not null | bcrypt cost 10; password 8–72 bytes UTF-8 |
| role | text not null | `USER` \| `ADMIN`, default `USER` |
| status | text not null | `ACTIVE` \| `DISABLED` \| `DELETED`, default `ACTIVE` |
| token_version | int not null default 1 | +1 on disable, delete, password change, admin reset, role change, logout-all (R§10) |
| must_change_password | bool not null default false | true after admin create / reset; false after a successful `POST /me/password` |
| preferred_locale | text null | `en` \| `vi`; null = never chosen (R§15) |
| details_version | int not null default 1 | +1 only on name / email / role change — admin `If-Match` (R§13) |
| version | int not null default 1 | +1 on every change — auth-cache and cache `aggregateVersion` |
| deleted_at | timestamptz null | set with status `DELETED` |
Indexes: `(role, status)`, `(status, created_at, id)`, `gin_trgm(name)`, `gin_trgm(lower(email))`.
State: `ACTIVE ⇄ DISABLED`; `ACTIVE | DISABLED → DELETED` (final; any other mutation → 409 `USER_DELETED`). On
DELETED: name → `Deleted user`, email → `deleted+<id>@invalid`, password_hash → random, token_version + 1. The API never shows
the stored placeholder: it returns `name: null, deleted: true`.

## event
| Column | Type | Rule |
|---|---|---|
| id | uuid pk | |
| title | text not null | 1–200 chars |
| starts_at | timestamptz not null | future and ≤ 2 years ahead at create / edit |
| capacity | int not null | 1–100,000 (`CHECK`) |
| confirmed_count | int not null default 0 | `CHECK (confirmed_count BETWEEN 0 AND capacity)` |
| waitlist_count | int not null default 0 | `CHECK (waitlist_count >= 0)` |
| status | text not null | `SCHEDULED` \| `CANCELLED` |
| cancelled_at | timestamptz null | |
| version | int not null default 1 | +1 on every change (seats, edit, cancel) — public ETag, cache floor |
| details_version | int not null default 1 | +1 only on title / start / capacity / status — admin `If-Match` |
| next_seq | bigint not null default 1 | FIFO counter, taken under the event lock |
| created_by | uuid fk app_user not null | organizer |
Indexes: `(status, starts_at, id)`, `(created_by)`, `gin_trgm(title)`, partial
`(id) WHERE waitlist_count > 0 AND confirmed_count < capacity` (promotion sweeper).
State: `SCHEDULED → CANCELLED` (final). "Started" = `now() >= starts_at` (derived; no edit, cancel or seat change
after start).

## registration
| Column | Type | Rule |
|---|---|---|
| id | uuid pk | |
| event_id | uuid fk event not null | |
| user_id | uuid fk app_user not null | |
| status | text not null | `CONFIRMED` \| `WAITLISTED` \| `CANCELLED` |
| seq | bigint not null | from `event.next_seq` under the lock; waitlist order |
| confirmed_at | timestamptz null | set on confirm or promotion |
| cancelled_at | timestamptz null | |
| cancelled_by | text null | `SELF` \| `ADMIN` \| `EVENT_CANCELLED` \| `USER_DELETED` |
| cancelled_by_user_id | uuid null | the admin, for `ADMIN` |
Indexes: partial unique `(event_id, user_id) WHERE status <> 'CANCELLED'`; unique `(event_id, seq)`;
`(event_id, status, seq)`; `(user_id, status)`; `(created_at)`.
Position of a WAITLISTED row = 1 + count(WAITLISTED of the event with `seq` < its `seq`) (R§6).
State: `CONFIRMED → CANCELLED`; `WAITLISTED → CONFIRMED` (promotion) or `→ CANCELLED`. A new sign-up after cancel is a
new row with a new `seq`.

## promotion
`id, event_id fk, registration_id fk (promoted), freed_by_registration_id fk null (null only for CAPACITY_INCREASE and
SWEEPER), reason (CANCEL | ADMIN_REMOVE | USER_DELETED | CAPACITY_INCREASE | SWEEPER), created_at`.
Index `(event_id, created_at, id)`.

## notification
`id, user_id fk, event_id fk null, kind (CONFIRMED | WAITLISTED | PROMOTED | REMOVED_BY_ADMIN | EVENT_CANCELLED),
message_key, params jsonb (eventTitle, startsAt, position?), occurred_at (from the outbox event), created_at, read_at
null`. Indexes `(user_id, occurred_at desc, id desc)`, partial `(user_id) WHERE read_at IS NULL`, `(created_at)`
(retention 90 d).

## admin_audit
`id, actor_id fk app_user, action (USER_CREATE, USER_UPDATE, USER_DISABLE, USER_ENABLE, USER_DELETE,
USER_RESET_PASSWORD, EVENT_CREATE, EVENT_UPDATE, EVENT_CANCEL, REGISTRATION_ADD, REGISTRATION_REMOVE, OUTBOX_RETRY,
EXPORT), target_type, target_id, before jsonb, after jsonb, request_id, created_at`. `before` / `after` never hold a
password, hash, name or email (`"<redacted>"`). Indexes `(created_at, id)`, `(actor_id, created_at)`,
`(target_type, target_id)`. Append-only: trigger `admin_audit_no_change` raises on UPDATE / DELETE.

## idempotency_key
`user_id, key (1–255), method, route, request_hash (HMAC, R§5), status (IN_PROGRESS | COMPLETED), lease_token uuid,
locked_until, response_status, response_body jsonb (ids only, no names or emails), created_at, expires_at (created +
24 h)`. PK `(user_id, key)`. Index `(expires_at)`. Bulk items use key `bulk:` + sha256 (69 chars).

## outbox_event
`id bigserial pk, aggregate_type, aggregate_id, type, payload jsonb {v, data, meta{correlationId, aggregateVersion}},
occurred_at, pending_deliveries int not null, done_at null`. Payloads hold ids, versions and codes only.
`CHECK (pending_deliveries >= 0)`; `done_at IS NOT NULL ⇔ pending_deliveries = 0`. Index `(done_at)`.
Types: `EventCreated, EventUpdated, EventCancelled, RegistrationConfirmed, RegistrationWaitlisted,
RegistrationCancelled, RegistrationPromoted, UserUpdated, UserDeleted` (subscriptions: R§7).

## outbox_delivery
`outbox_id fk (on delete cascade), consumer (notifications | cache-invalidator | user-deletion), attempts int,
available_at, lease_token uuid null, last_error, first_failed_at null, delivered_at null, dead_at null`. PK `(outbox_id, consumer)`.
Indexes: partial `(consumer, available_at, outbox_id) WHERE delivered_at IS NULL AND dead_at IS NULL`;
`(dead_at) WHERE dead_at IS NOT NULL`; `(consumer, delivered_at)`. Ack / fail / dead updates are guarded by
`delivered_at IS NULL AND dead_at IS NULL` (R§7); retention keeps an event while any of its deliveries is dead.

## inbox
`consumer text, outbox_id bigint fk (on delete cascade), processed_at`. PK `(consumer, outbox_id)`. Used only by
`notifications`.

## job_lease
`job text pk, owner text null, lease_token uuid null, expires_at timestamptz not null default 'epoch'`. One row per
scheduled job (rows inserted on start, conflict ignored). Taken / renewed / released by guarded ORM updates (R§7, R§20).

## Redis keys (cache only, never the source of truth — R§9)
Prefix `seats:v1:`. `epoch`, `events:gen`, `names:gen` (no TTL); `event:{id}` (60 s); `event:{id}:none` (10 s);
`event:{id}:v{v}:n{ng}:{attendees|waitlist}:{cursor}` (10 s); `events:g{gen}:{cursor}` (30 s); `user:{id}:auth`
(60 s); `lock:{key}` (2 s); `rl:*`; `loginfail:{sha256(lower(email))}:{ip}` and `loginfail:{sha256(lower(email))}`
(15 min); `pwfail:{userId}` (15 min); `fault:{route}` (e2e only). Cache envelope: `{ "e": epoch, "floor": n, "v": n, "raisedAt": ms, "data": {…} }`.
