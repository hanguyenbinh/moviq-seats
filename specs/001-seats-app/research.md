# Design: Seats (001-seats-app)

**Status**: consolidated 2026-12-19 after 3 doubt-review cycles, one speckit-analyze pass and a 3-reviewer detailed
review. Every rule is stated **once, here**; nothing below is superseded. The review history (findings and how each was
handled) is in `research-history.md` (archive, not authoritative).
**Spec**: `spec.md` · **Schema**: `data-model.md` · **API**: `contracts/api.md` · **Tasks**: `tasks.md`.
Sections are cited as R§n. Figures marked *expected* have not been run; they become facts only after the load phase.

## 1. Summary and decisions (U 2026-12-19)
NestJS 11 + PostgreSQL 16 + Redis 7 + React 18. One repo, `docker compose up --build`. Modular monolith: an **api**
process (HTTP) and a **worker** process (outbox relay, consumers, scheduled jobs) from one codebase. JWT auth; clean
architecture; Idempotency-Key and transactional outbox on every write; Redis cache-aside for hot reads; rate limits;
versioned migrations; soft delete; admin console; English + Vietnamese.

| Decision | Why | Rejected |
|---|---|---|
| Modular monolith + worker | a seat change and its promotion must commit in one DB transaction | microservices: sagas / distributed locks for no gain |
| Pessimistic lock on the event row, counters on the row | hot row, very short lock | optimistic retry storms; SERIALIZABLE aborts |
| Idempotency-Key, COMPLETED written in the effect transaction | effect and answer commit together | client-only dedupe |
| Transactional outbox + per-consumer delivery rows | no lost or phantom events; one failing consumer never blocks another | publish after commit |
| Redis cache-aside, versioned envelope, after-commit invalidation + outbox repair | fresh ≤ 5 s, never older than DB | write-through; seat counters in Redis |
| Redis-backed rate limits, fail-open | shared by replicas | in-memory limits (wrong with 2 replicas) |
| JWT + `token_version` | simple and revocable | DB sessions; plain JWT without revocation |
| Soft delete + anonymisation | history and positions stay correct | hard delete |
| react-i18next + ICU, server sends codes | language can change after the fact | server-rendered text |
| k6 | scriptable, thresholds fail the run | JMeter, artillery |

## 2. Architecture and layers
```
api/src/
  main.ts  worker.ts  migrate.ts  seed.ts
  app.setup.ts                     # configureApp(app): pipes, filters, guards, trust proxy — used by main and tests
  shared/{domain,application,infrastructure,web}/   # kernel + cross-cutting infrastructure
  identity/{domain,application,infrastructure,web}/
  events/{domain,application,infrastructure,web}/
  notifications/{domain,application,infrastructure,web}/
  admin/{application,infrastructure,web}/           # admin use cases reuse identity/events domain
  worker/{scheduler.ts,jobs/}
api/test/{arch,int,support}/       # unit specs sit next to the code as *.spec.ts
```
- `domain` imports only `domain` and `shared/domain`; `application` imports `domain` + ports; `infrastructure`
  implements ports; `web` holds controllers and DTOs. Enforced by dependency-cruiser in `api/test/arch/layers.spec.ts`.
- Use cases are classes with one `execute()`; ports are interfaces (`UnitOfWork`, repositories, `Clock`,
  `IdGenerator`, `PasswordHasher`, `TokenIssuer`, `OutboxWriter`, `Cache`, `EventAdmission`).
- Unit tests use in-memory fakes of the ports (`api/test/support/fakes/`); integration tests use real Postgres + Redis.

## 3. Request pipeline (order is fixed)
NestJS order is guards → interceptors → pipes → handler. To make "validate before claim" and "admission before claim"
true, idempotency and admission are **not** interceptors; they live in an application wrapper `CommandRunner` that the
controller calls after the ValidationPipe has validated the DTO.

All routes live under the global prefix `/api` (`app.setGlobalPrefix('api')` in `configureApp`), in tests too; health
is `GET /api/health`.

1. nginx: per-IP `limit_req`/`limit_conn` (§11), sets `X-Forwarded-For $remote_addr` (overwrites any client value).
2. Global guard `IpThrottleGuard` (per-IP limits, key = `req.ip` with `trust proxy 1`).
3. Global guard `JwtAuthGuard` (optional on public routes): verifies the JWT, loads `user:{id}:auth` (§9), rejects
   `tv` mismatch / not ACTIVE / expired → 401 `UNAUTHENTICATED` — also on public routes when a token is sent, except
   `/auth/*`, which ignores `Authorization` (the web never sends it there; an expired token cannot block login). A token
   whose `tv` is greater than the cached `tokenVersion` is a cache miss: the guard re-reads the DB before deciding (no token =
   anonymous).
4. Global guard `MustChangePasswordGuard` (authenticated routes only): 403 `PASSWORD_CHANGE_REQUIRED` except
   `GET /me`, `PATCH /me/preferences`, `POST /me/password`.
5. Route guard `UserThrottleGuard` (per-user and per-email limits; needs step 3).
6. Route guard `AdminGuard` on `/admin/*`; owner checks inside use cases.
7. `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) → 400 `VALIDATION_FAILED` + `fields[]`.
8. Controller → `CommandRunner.run({key, user, route, hash, admissionEventId?}, useCase)`:
   a. **Replay lookup** (read only): key COMPLETED and not expired → same hash: return stored response with
      `Idempotent-Replayed: true`; other hash → 422 `IDEMPOTENCY_KEY_MISMATCH`. No admission needed for a replay.
   b. **Admission** (sign-up, cancel, admin seat writes): per-event FIFO semaphore, 8 holders per instance, wait ≤ 10 s,
      else 503 `BUSY_RETRY` (no claim was made).
   c. **Claim** (§5) → d. **effect transaction** (§4) → e. release admission.
9. `HttpErrorFilter` maps every error to `{code, message, params, fields?, requestId}` + header `X-Request-Id`. The
   request id is a server-generated UUIDv7; a client-sent `X-Request-Id` is ignored.

## 4. Transactions and locks
- READ COMMITTED + explicit locks (ORM lock modes, §20). Write-pool connections open with `lock_timeout = 5s`,
  `statement_timeout = 15s` and `idle_in_transaction_session_timeout = 20s`, set as pg connection `options` (no SQL is
  sent, §20). All three are env-configurable (tests shorten them).
- **Global lock order**: `event` rows (ascending id) → `registration` rows (ascending id) → `app_user` rows
  (ascending id, `FOR SHARE` or `FOR UPDATE`) → inserts. Candidates are selected first, then locked in id order.
  Never an `app_user` lock before an `event` lock in one tx. A user-only tx (disable, delete, reset) takes no event lock.
- `registration` rows are written only while the tx holds that event's lock, so promotion writes after the user batch
  keep the order.
- **One user lock batch per tx**: the tx first computes its user set — the actor, target users, promotion candidates,
  and every ADMIN row when the last-admin rule applies — then locks the whole set in one
  `SELECT … WHERE id = ANY($1) ORDER BY id FOR UPDATE` (`FOR SHARE` when no member is written). No user row is locked
  twice or upgraded, so user locks never deadlock. Txs that may promote select their candidates (under the event lock,
  which keeps that set stable) before taking the batch.
- `40P01` → retry the whole tx once, then 503 `BUSY_RETRY`. `55P03`, `57014`, pool acquire timeout → 503 `BUSY_RETRY`
  + `Retry-After: 1`; the claim is released (§5).
- **Actor re-check**: every write tx includes the caller in its user lock batch and requires
  `status = ACTIVE`, `token_version = tv`, and for admin writes `role = ADMIN`; else 401 `UNAUTHENTICATED`.
- **Target re-check**: a target user that must be ACTIVE (admin add attendee, event organizer) is in the same batch and
  re-checked under the lock (409 `USER_NOT_ACTIVE`).
- Pools per api instance: `write` 20, `read` 10, acquire timeout 10 s. Worker: one pool of 5 + 1 dedicated scheduler
  connection. Postgres `max_connections = 150`: api 2 × 30 + worker 2 × 6 + migrate 1 + tests (in band) 6 +
  psql/admin 10 = 89.

## 5. Idempotency (Stripe / IETF Idempotency-Key)
- Required (`Idempotency-Key`, 1–255 visible ASCII) on: create event, sign-up, cancel, every admin write except exports
  (GET, no claim). Client keys starting with `bulk:` → 400 `VALIDATION_FAILED`.
  Not on register, login, `/me/*` (natural behaviour: register retry → `EMAIL_TAKEN`; password change retry with the
  old password → `INVALID_CURRENT_PASSWORD`, the user logs in with the new one — recorded risk §17).
- Scope `(user_id, key)`. Hash = HMAC-SHA256(server secret `IDEMPOTENCY_HMAC_SECRET`; method, route template, path
  params, normalised query, canonical body, `If-Match`).
- **Claim**: `INSERT … (status IN_PROGRESS, lease_token = new uuid, locked_until = now()+60s) ON CONFLICT DO NOTHING`.
  On conflict, `SELECT`: COMPLETED → replay / 422; IN_PROGRESS with live lease → 409 `IDEMPOTENCY_IN_PROGRESS`
  (+`Retry-After: 1`); expired lease or `expires_at < now()` → take over with `UPDATE … SET lease_token = new WHERE
  lease_token = old`; no row (deleted between insert and select) → loop, at most 3 times.
- **Effect tx** ends with `UPDATE idempotency_key SET status='COMPLETED', response_status, response_body WHERE
  user_id, key, lease_token = mine, status = 'IN_PROGRESS'`; **0 rows → the whole effect tx rolls back**, then the
  stored response (if COMPLETED) or 409 is returned. So a request that lost its lease can never commit an effect.
- **After commit nothing changes the answer**: the first response is built from data read inside the effect tx (names
  included); after-commit hooks (cache, generations) are best-effort and logged and never change the status. A committed
  key is never deleted (CT-28). A lost COMMIT acknowledgement is the same case: the release is guarded by
  `status = 'IN_PROGRESS'`, so a COMPLETED key stays and the retry replays (CT-29).
- Lease 60 s > worst case after admission (acquire 10 + lock 5 + one deadlock retry 15 = 30 s). Bulk requests
  heartbeat every 10 s (`UPDATE locked_until … WHERE lease_token = mine`). Lease and heartbeat are env-configurable.
- Domain error (4xx from the use case, except 401) → effect tx rolled back → stored as COMPLETED with that status in a
  short tx (token-guarded), so a retry gets the same error; if that store fails, the claim is deleted (token-guarded) and, if the delete fails
  too, it expires with its lease (≤ 60 s, recorded risk). Every other exit before commit (401 from the actor
  re-check, 503, 500) deletes the claim with `WHERE lease_token = mine AND status = 'IN_PROGRESS'`. Validation 400
  never reaches the claim.
- Stored bodies hold **ids, not names or emails**; a replay resolves names again from the DB.
- Bulk: one outer claim, hash over `(action, sorted unique ids)`; each item runs in its own tx under the derived key
  `bulk:` + sha256(outerKey + ':' + action + ':' + id) (69 chars) with item hash `(action, id)`. Each item result is what the single
  route would answer for that item: user bulk (disable / enable / delete) on a user already in that state → `ok:true`,
  no change, no audit row; `bulk-cancel` of a cancelled event → `EVENT_CANCELLED`, of a started one → `EVENT_STARTED`;
  `bulk-remove` of a CANCELLED registration → `NOT_SIGNED_UP`, on a cancelled or started event → that event code. Item results carry domain codes only. A transient
  item failure (503, 500, 401) stops the run: finished items stay stored under their item keys, the outer claim is
  deleted and the request answers 503 `BUSY_RETRY`; the retry with the same key replays finished items and runs the
  rest. The outer response is stored when all items finish.
- Expiry 24 h; a cleanup job deletes `expires_at < now()` rows with no live lease.

## 6. Seats: rules and algorithms
- **Check order on every event write**: event exists (404) → event CANCELLED (`EVENT_CANCELLED`) → started
  (`EVENT_STARTED`) → the rest.
- Event counters: `confirmed_count`, `waitlist_count`, `next_seq`; `CHECK (confirmed_count BETWEEN 0 AND capacity)`,
  `CHECK (waitlist_count >= 0)`. Capacity 1–100,000.
- **Sign-up** (event locked): cancelled → `EVENT_CANCELLED`; started (`now() >= starts_at`) → `EVENT_STARTED`;
  active spot exists → 200 `alreadySignedUp`; `seq = next_seq++`; **CONFIRMED iff `confirmed_count < capacity AND
  waitlist_count = 0`**, else WAITLISTED (no one jumps a non-empty waitlist). `version + 1`; outbox
  `RegistrationConfirmed|Waitlisted`.
- **Position** = 1 + count(WAITLISTED of the event with `seq` < mine) (index `(event_id, status, seq)`); waitlist pages
  ordered and cursored by `seq`.
- **Free a seat** (self cancel, admin remove, user-deletion consumer): event locked; registration loaded with
  `WHERE id = ? AND event_id = ?` (else 404 `NOT_FOUND`); event cancelled → `EVENT_CANCELLED`; started →
  `EVENT_STARTED`; registration CANCELLED → `NOT_SIGNED_UP`;
  set CANCELLED (`cancelled_by` SELF | ADMIN | USER_DELETED | EVENT_CANCELLED); if it was CONFIRMED →
  `confirmed_count - 1` and **promote(1)**; if WAITLISTED → `waitlist_count - 1`.
- **promote(n)** (event locked, n ≤ 50 per tx): the candidates (next waitlisted rows by `seq`, at most n + 50) are
  selected before the tx's user lock batch (§4) and locked in it; walk them in `seq` order: DELETED user → cancel the row (`USER_DELETED`,
  `waitlist_count - 1`); else (ACTIVE or DISABLED — rule C20) → CONFIRMED, `confirmed_at`, promotion row (`reason`,
  `freed_by_registration_id` null only for CAPACITY_INCREASE and SWEEPER), counters, outbox `RegistrationPromoted`. Stops after n
  promotions or the row budget. Leftover free seats with a non-empty waitlist are fixed by the **promotion sweeper**
  (§7). Invariant: `waitlist_count > 0 ⇒ confirmed_count = capacity`, except for at most one sweeper interval (10 s)
  after a capped promotion; sign-ups cannot take those seats (rule above).
- **Capacity change** (admin, `If-Match` = `details_version`): decrease below `confirmed_count` →
  `CAPACITY_BELOW_CONFIRMED` with `params.confirmed`; increase → promote(min(delta, 50)) in the same tx, rest by sweeper.
- **Cancel event**: already cancelled → `EVENT_CANCELLED`; started → `EVENT_STARTED`; set CANCELLED, all active rows
  CANCELLED (`EVENT_CANCELLED`) by one `UPDATE … RETURNING`, counters 0, outbox `EventCancelled` + one
  `RegistrationCancelled{reason: EVENT_CANCELLED}` per row by `INSERT … SELECT` (*expected* 0.5–2 s at 100,000 rows;
  admin-only, rare; sign-ups waiting on that event get 503, retry, then `EVENT_CANCELLED`).
- **Admin add attendee**: target user must exist (404 `NOT_FOUND`) and be ACTIVE (409 `USER_NOT_ACTIVE`), re-checked
  in the user lock batch (§4) so a concurrent delete cannot leave a DELETED user CONFIRMED (CT-27); runs the
  sign-up rule; an existing spot → 409 `ALREADY_SIGNED_UP` (the admin path maps `alreadySignedUp` to 409).
- **Admin remove attendee**: "free a seat" with `cancelled_by = ADMIN`; started → `EVENT_STARTED`; no reason text.
- **Re-sign-up** after own cancel: new row, new `seq` (end of line) (FR-013).

## 7. Outbox, deliveries, consumers, jobs
- In the effect tx: `outbox_event(type, aggregate, payload{v:1, data, meta{correlationId, aggregateVersion}},
  occurred_at, pending_deliveries)` + one `outbox_delivery(outbox_id, consumer)` per subscribed consumer. Payloads carry ids, versions and codes only —
  never names, emails or passwords; `last_error` is truncated and scrubbed the same way.
- **Subscriptions** (static, `api/src/shared/application/subscriptions.ts`):
  | Event type | notifications | cache-invalidator | user-deletion |
  |---|---|---|---|
  | EventCreated, EventUpdated, EventCancelled | – | ✓ | – |
  | RegistrationConfirmed, RegistrationWaitlisted, RegistrationPromoted | ✓ | ✓ | – |
  | RegistrationCancelled (reason ADMIN or EVENT_CANCELLED) | ✓ | ✓ | – |
  | RegistrationCancelled (reason SELF or USER_DELETED) | – | ✓ | – |
  | UserUpdated (any of name, email, role, status, token_version) | – | ✓ | – |
  | UserDeleted | – | ✓ | ✓ |
  `pending_deliveries` = number of subscribed consumers.
- **Relay**: one loop per consumer in each worker: `SELECT … FROM outbox_delivery WHERE consumer = $1 AND
  delivered_at IS NULL AND dead_at IS NULL AND available_at <= now() ORDER BY available_at, outbox_id LIMIT 100 FOR
  UPDATE SKIP LOCKED`, set `available_at = now()+60s` (lease), commit; dispatch each outside a tx. Right before each
  dispatch the lease is renewed (`UPDATE … SET available_at = now()+60s WHERE … AND delivered_at IS NULL AND dead_at IS
  NULL`; 0 rows → skip it). Each lease writes a fresh `outbox_delivery.lease_token`; ack, failure and dead updates add
  `AND lease_token = $mine`, so a relay that lost its lease changes nothing. A dispatch must finish within 30 s: the
  `user-deletion` consumer handles at most 50 rows per dispatch and, if more remain, answers "continue" (the delivery
  is re-leased at once, `attempts` unchanged). Batch 100 (20 for `user-deletion`). Poll again at once after a full batch, else after
  250 ms.
  No per-aggregate ordering; consumers are order-insensitive (notifications sorted by `occurred_at`; cache writes
  version-guarded; user-deletion re-reads state).
- **Ack** (one tx): `UPDATE outbox_delivery SET delivered_at = now() WHERE outbox_id = $1 AND consumer = $2 AND
  delivered_at IS NULL AND dead_at IS NULL RETURNING 1`; only if one row came back, `UPDATE outbox_event SET
  pending_deliveries = pending_deliveries - 1, done_at = CASE WHEN pending_deliveries = 1 THEN now() END WHERE id = $1`.
  The guard ignores a late second ack and the row lock serialises concurrent acks, so `done_at` is set exactly once
  (CT-17, CT-26). Failure and dead updates use the same guard.
- **Failure**: `attempts + 1`, `last_error` (truncated, no secrets), `available_at = now() + min(2^attempts s, 5 min)`.
  Dead (`dead_at`; counts as done in `pending_deliveries`): notifications after 8 attempts; cache-invalidator and
  user-deletion after 24 h of failure. Dead rows show in `/admin/health` and `/admin/outbox`.
- **Admin retry** `(outboxId, consumer)` where `dead_at IS NOT NULL`: clears `dead_at`, `attempts`, `first_failed_at`, sets
  `available_at = now()`, `pending_deliveries + 1`, `done_at = NULL`, one tx (locks the delivery, then `outbox_event` — the order the ack uses; retention deletes only events whose
  deliveries are all delivered, rows that ack and retry never lock), audit row; else 409 `NOT_FAILED`.
- **Inbox** only for `notifications` (DB-only effect): insert `inbox(consumer, outbox_id)` + notification in one tx;
  conflict → skip. `cache-invalidator` and `user-deletion` are idempotent by themselves.
- **user-deletion consumer**: pages the user's CONFIRMED/WAITLISTED rows on events not started, 50 per page; each row in
  its own tx via "free a seat" (re-checks start under the lock; started → skip). Already CANCELLED → skip.
- **Scheduled jobs** (`api/src/worker/scheduler.ts`; each run takes the job's `job_lease` row with a guarded ORM update
  (`expires_at < now` → owner, new `lease_token`, `expires_at = now + 30 s`; 0 rows → skip the tick), renews it every
  10 s guarded by its `lease_token`, and releases it at the end (`expires_at = now`, same guard), so two workers never
  run a job at once; each worker also keeps an in-process "running" flag per job and skips a tick while the job runs; a
  failed renewal (lease lost) gives the running job an abort signal and it stops after its current tx; all deletes
  idempotent; user decision 2026-12-19, §20): promotion sweeper every 10 s (events with `waitlist_count > 0 AND
  confirmed_count < capacity AND status = 'SCHEDULED' AND starts_at > now()`, promote(50) each, own tx per event);
  outbox retention hourly (`done_at` older than 7 d and no dead delivery — dead rows stay until an admin retries them;
  locks the event row first; cascades deliveries and inbox); idempotency cleanup hourly;
  notification retention daily (> 90 d).

## 8. Notifications
Kinds: CONFIRMED, WAITLISTED (params.position), PROMOTED, REMOVED_BY_ADMIN, EVENT_CANCELLED. None for self cancel or
user-deletion cancel. Row = `message_key` + `params` (event title, start, position) + `occurred_at`; the web renders
text in the reader's language. List order and cursor `(occurred_at desc, id desc)`; ETag
`"<newest occurred_at>-<newest id>-<unread>"` (no `max(uuid)`); mark-read scoped `WHERE user_id = caller` (`ids` absent → all; `[]` → 400; 1–100 ids; foreign ids ignored). The web
polls every 15 s with `If-None-Match` (paused while `mustChangePassword` is true).

## 9. Redis cache (cache-aside; DB is the only source of truth)
- **Envelope** `{e: epoch, floor, v, raisedAt, data}`. `floor` = lowest version a reader may serve; `v` = version of
  `data`.
- **Write path** (after commit only, never inside a tx): Lua `raise_floor(key, N)` sets `floor = max(floor, N)`,
  `raisedAt = now`, keeps `data` (for SWR); on an absent key it writes a floor-only envelope (TTL 60 s), so a slow
  reader cannot refill older data. If Redis refuses (OOM, timeout) → `DEL key` attempt; if that also fails, the
  instance marks itself dirty and INCRs the epoch on its next successful Redis call (the breaker records a failure). The outbox `cache-invalidator` repeats `raise_floor` with `meta.aggregateVersion` (repair).
- **Read path**: envelope with `e = current epoch` and `v ≥ floor` → fresh. `v < floor` (stale) → if the request has
  no `minVersion` and `now − raisedAt < 2 s`, serve the stale data **with its own `v` in the ETag** while one
  single-flight refill runs; else wait for the refill (≤ 200 ms) or read the DB. Miss → single-flight
  (`SET lock NX PX 2000` with owner token, released by Lua compare) → DB read (snapshot) → Lua `refill` writes only if
  the epoch captured before the DB read is still current AND `new.v ≥ floor AND (no data OR new.v > data.v)`.
- **Epoch** `seats:v1:epoch`: when an instance's breaker goes open → closed, or its Redis connection reconnects, it
  `INCR`s the epoch. Entries from an older epoch are misses, so nothing cached before an outage is served after it.
  While Redis is unreachable the breaker sends every read to the DB (50 ms timeout, opens after 5 failures in 10 s,
  half-open after 5 s). This keeps the ≤ 5 s promise during and after outages.
- **Keys** (prefix `seats:v1:`, TTL ±10% jitter): `event:{id}` summary incl. organizer name, `nv` (names generation at
  read) — 60 s; `event:{id}:none` — 10 s; `event:{id}:v{v}:n{ng}:{attendees|waitlist}:{cursor}` — 10 s;
  `events:g{gen}:{cursor}` list of ids + static fields — 30 s (seats per row come from `event:{id}` summaries by MGET,
  same rules, single-flight on misses); `user:{id}:auth` `{status, tokenVersion, role, mustChangePassword}` — 60 s,
  **never served stale** (stale = miss → DB with single-flight); counters `events:gen`, `names:gen`, `epoch` (no TTL);
  `rl:*`; `loginfail:{sha256(lower(email))}:{ip}`; `pwfail:{userId}`; `lock:*`.
- **Generations**: `events:gen` INCR after commit on event create / edit / cancel (and by the invalidator);
  `names:gen` INCR on user rename and delete (and by the invalidator for `UserUpdated`/`UserDeleted`). A summary or
  page whose stored `nv`/`ng` ≠ current `names:gen` is a miss.
- **Snapshots**: event page, `/me` status, attendee/waitlist pages read `event.version` first, then rows, in one
  `REPEATABLE READ READ ONLY` tx on the `read` pool.
- **Read-your-writes**: write responses return the new `version`; the web's refetch sends `?minVersion=N`, which never
  accepts data with `v < N`.
- Redis: `maxmemory 256mb`, `maxmemory-policy noeviction`; memory alarm at 80% on `/admin/health`. Short TTLs on
  versioned pages bound memory (*expected* < 50 MB under L1). Seats are never counted in Redis.

## 10. Auth
- bcrypt cost 10 (async, `UV_THREADPOOL_SIZE=8`); password 8–72 bytes UTF-8. JWT HS256, 12 h, claims `sub, role, tv,
  exp`; `JWT_SECRET` ≥ 32 chars checked at boot (process exits otherwise).
- `token_version + 1` on: disable, delete, password change, admin reset, role change, `POST /me/logout-all`.
- `must_change_password` is set by admin create / reset and cleared by a successful `POST /me/password` in the same tx;
  it is an auth field (auth cache + `UserUpdated`).
- Plain log out only discards the token in the browser; it stays valid until `exp` (12 h). "Log out everywhere"
  revokes it (README).
- Login: same 401 `INVALID_CREDENTIALS` body and bcrypt timing (dummy hash) for unknown emails; `ACCOUNT_DISABLED`
  only after a correct password; DELETED users cannot log in (email anonymised). Failure counter per `(ip,
  sha256(email))`: 5 per 15 min → 429 `TOO_MANY_ATTEMPTS` (also for a correct password while locked; documented);
  per-email total 50 per 15 min → 1 s delay per attempt, never a refusal; success resets the `(ip, email)` counter.
- `POST /me/password` failures per user: 5 per 15 min → 429 `TOO_MANY_ATTEMPTS`.
- Web keeps the token in `localStorage` (trade-off in README; CSP §11 limits XSS risk).
- Logs (pino): redact `authorization`, `password`, `currentPassword`, `newPassword`, `temporaryPassword`, query `q`,
  and emails in URLs.

## 11. Rate limits, nginx, headers
| Rule | Key | Limit (profile `default`) |
|---|---|---|
| nginx `/api` | IP | 20 r/s burst 40; 50 connections |
| app, any route | IP | 300 / min |
| `POST /auth/register` | IP | 5 / 10 min |
| `POST /auth/login` | IP | 10 / min (+ failure rules §10) |
| `POST /events` | user | 10 / min |
| sign-up / cancel | user | 30 / min |
| admin writes | user | 60 / min |
| CSV export | instance | 1 at a time → 429 `RATE_LIMITED`, `Retry-After: 30` |
Profiles (`RATE_LIMIT_PROFILE`, read by the app and by `web/docker-entrypoint.d/10-limits.envsh`, which maps the
profile to the `limit_req` / `limit_conn` numbers before `envsubst` renders the template; unset → `default`): `default`; `test` and `e2e` (all limits × 100; login
failure rules kept); `load` (× 50); `limits` (default values; L6 proves they trigger). Over limit → 429 +
`Retry-After` + `RateLimit-*`. Redis down → limiter fails open (recorded risk).
nginx (`web/nginx.conf.template`): `resolver 127.0.0.11 valid=10s` + variable upstream (follows replica restarts);
`proxy_set_header X-Forwarded-For $remote_addr`; `proxy_intercept_errors off`; `limit_req_status 429`,
`limit_conn_status 429`; `error_page 413 429 502 504` for nginx-generated errors only → JSON `{code: PAYLOAD_TOO_LARGE | RATE_LIMITED |
UNKNOWN_OUTCOME}` + `Retry-After: 1`; `client_max_body_size 128k` (the app's 100 kB limit answers first); headers `Content-Security-Policy: default-src
'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`. Only nginx
publishes a host port (8080). api, db, redis are internal; `docker-compose.test.yml` publishes db 5433 and redis 6380
for the host-run test runner. Project names keep stacks apart: base `seats`, test `name: seats-test`, e2e override
`name: seats-e2e`, load override `name: seats-load`. Compose reads `.env` (`env_file`); `.env.example` leaves
`RATE_LIMIT_PROFILE` unset (overrides set it in `environment:`); the
quickstart copies `.env.example`, whose placeholder secrets are for the local demo only. Behind Docker Desktop all
browsers may share one source IP, so per-IP limits apply to the whole demo (README).
`Cache-Control: no-store` on auth, `/me*`, `/notifications`, `/events/:id/me`, `/events/:id/manage`, `/admin/*`, CSV.

## 12. Validation bounds
name 1–100 (trimmed); email ≤ 254, basic RFC 5322; password 8–72 bytes; title 1–200; `startsAt` ISO-8601 with offset,
future, ≤ 2 years ahead; capacity integer 1–100,000; `q` ≤ 100 (LIKE wildcards escaped); `limit` 1–100; `page` 1–500;
`pageSize` 20|50|100; `sort` from a per-route allow-list; `ids` 1–100 unique uuids (events bulk 1–50); `cursor` opaque
base64 of the sort key (bad → 400); `:id` uuid (bad → 400; the web shows the not-found page for a 400 on a page load); static routes (`export.csv`)
registered before `:id` routes; PATCH bodies need ≥ 1 field; `If-Match` accepts `"n"` and
`W/"n"`. Body > 100 kB → 413 `PAYLOAD_TOO_LARGE`; malformed JSON → 400 `VALIDATION_FAILED`; unknown route → 404
`NOT_FOUND`. Check order on admin PATCH: 404 → 428 → 412 → domain 409.

## 13. Admin
- Lists: offset pages (`page`, `pageSize`, `total`) for users, events, registrations, promotions; cursor without total
  for outbox deliveries and audit. Every sort ends with `id` as tie-breaker. Date filters: `from` inclusive, `to`
  exclusive (a date picker sends the next day's midnight), ISO-8601 with offset; dashboard "today" uses the `tz` query (IANA name). `status=upcoming|past` exclude
  cancelled; `cancelled` shows only cancelled. Users list hides DELETED unless `status=DELETED`.
- Users: create (temporary password, `must_change_password`), edit (`If-Match` = `details_version`: name, email, role),
  disable / enable, reset password, delete, view registrations, bulk disable / enable / delete, CSV. Any mutation other
  than delete on a DELETED user → 409 `USER_DELETED`. Self disable / delete / demote / reset-password → 409 `SELF_ACTION` (checked
  first); an action that would leave 0 ACTIVE admins → 409 `LAST_ADMIN` (count `role = 'ADMIN' AND status =
  'ACTIVE'` excluding the target, all ADMIN rows in the tx's user lock batch, §4). Single-route no-ops (disable a DISABLED user, enable an ACTIVE one,
  delete a DELETED one) → success, no change, no audit row. Write responses never include email (the UI refetches
  `GET /admin/users/:id`); read routes with email: users list, `GET /admin/users/:id`, admin registrations,
  `/events/:id/manage`, exports. A deleted user is returned as `name: null, deleted: true` everywhere; the web and CSV
  render the localized "Deleted user" label.
- Dashboard: users (total, active, disabled), events (upcoming, past, cancelled, full, with waitlist), confirmed and
  waitlisted totals, sign-ups today, the 5 events closest to full, outbox pending / dead.
- Events: create (ACTIVE organizer), edit, cancel, bulk cancel, CSV, registrations (list with `q` + `status`, add,
  remove, bulk remove, CSV), promotion history.
- Background messages: deliveries list (status pending|delivered|dead, consumer, type, dates), retry dead.
- Audit: one row per admin action, each bulk item and each export (`EXPORT`), in the same tx as the action — except
  `EXPORT`, written in its own short write-pool tx before streaming starts (so a cut download is still audited);
  `before`/`after` with name and email as `"<redacted>"`; append-only trigger.
- CSV: `text/csv; charset=utf-8` with BOM; cells starting `= + - @ \t \r` get a leading `'`; probe `LIMIT 50001` in the
  same snapshot before headers → 413 `EXPORT_TOO_LARGE`; server cursor 1,000 rows; read pool; headers and labels in
  `?lang=en|vi` (the web sends its current language; default `en`); read-pool connections have no
  idle-in-transaction timeout (connection `options`, §20); the export tx is bounded instead by a 120 s export deadline and by the client socket closing (either → rollback,
  connection released); the last row is `#END,<row count>` so a cut file is detectable. The web downloads via `fetch` + blob (token header).
- UI: one layout and sidebar; tables with search, filter bar, sortable columns, pagination, bulk select; drawers; the
  URL holds filters; confirm dialogs name the target and count; 412 banner + reload; toasts; empty / loading / error
  states.

## 14. Web
Routes: `/`, `/login`, `/register`, `/events/new`, `/events/:id`, `/events/:id/manage`, `/notifications`, `/account`,
`/admin`, `/admin/users`, `/admin/users/:id`, `/admin/events`, `/admin/events/:id`, `/admin/messages`, `/admin/audit`,
`*` (not found). `RequireAuth` redirects to `/login?returnTo=<path>`; `returnTo` is used only if it starts with one `/`, has no `//` or
`\`, resolves to `location.origin` and is not `/login` or `/register` (else `/`); `RequireAdmin` shows the
Forbidden page. Error handling per `contracts/api.md` §Error codes: `NOT_FOUND` on a page load → not-found page, on a
mutation → toast. Retry: same key for `BUSY_RETRY` and `UNKNOWN_OUTCOME` (max 3, `Retry-After` + jitter) and
`IDEMPOTENCY_IN_PROGRESS` (10 s total), only on IK routes; on register, login and password change `UNKNOWN_OUTCOME`
shows "check your account / try logging in" with no retry. Log out only on `UNAUTHENTICATED`. Event page polls every 5 s with
`If-None-Match`. Layout has the language switcher and the notifications bell on every page.
Accessibility: WCAG 2.1 AA basics (labels, keyboard, visible focus, focus trap in dialogs, contrast ≥ 4.5:1).

## 15. Languages
react-i18next + i18next-icu; `en` default and fallback, `vi`. Catalogs `web/src/i18n/{en,vi}/{common,events,admin,
errors,validation}.json`. Choice: account `preferred_locale` if not null → `localStorage` → browser (`vi*`) → `en`; if
the account value is null at login, the current choice is saved once. Changes call `PATCH /me/preferences` (does not
change `details_version`). Errors `t('errors.' + code, params)`; field errors `t('validation.' + rule, params)`; dates
and numbers via `Intl` in the browser time zone with fixed options, date before time (`19/12/2026 19:00` in `vi`,
`12/19/2026, 7:00 PM` in `en`); notifications from key + params; CSV by `?lang`. Every task that adds a key adds it to
`en` and `vi` (the `vi` value may be the English text until T133 translates it).
Check (`web/src/i18n/catalog.spec.ts`): `en` and `vi` key sets equal; ICU parses; every server `ErrorCode` and every
validation rule (`api/src/shared/domain/validation-rule.ts`) has a key; client-only codes in
`web/src/api/client-codes.ts` (`UNKNOWN_OUTCOME`) also have keys. Web imports the server enums through the shared
folder `contracts-ts/` (copied by a build script; the web image builds with the repo root as context and copies
`api/src/shared/domain/` in).

## 16. Migrations, seed, startup
- MikroORM migrations, timestamp-named (`Migration20261219000000_init.ts`), never edited after merge,
  expand → migrate → contract; each has `down`; generated from the entities (§20); the one-shot compose `migrate`
  service is the only runner (api and worker never migrate); test up → down → up.
- Compose order: `db` and `redis` healthy → one-shot `migrate` (`node dist/migrate.js`: migrations, then seed) exits 0
  → `api` ×2 and `worker` ×2 (`service_completed_successfully`) → `web` after `api` healthy (`GET /api/health`).
- **Seed** (`api/src/seed.ts`; refused when `NODE_ENV=production`; writes through repositories, not use cases, so it can create a started event; runs only
  when `app_user` is empty; dates relative to now): users `admin@seats.test` (ADMIN), `organizer@`, `alice@`, `bob@`,
  `carol@`, `dave@`, `erin@` (all `@seats.test`; test passwords in README and `.env.example`); events by organizer:
  "Intro to TypeScript" (now + 7 d, capacity 3: alice, bob, dave CONFIRMED; erin WAITLISTED #1), "Product Demo Night"
  (now + 14 d, capacity 20, empty), "Morning Standup" (started: now − 1 h, capacity 10, alice CONFIRMED). Reset:
  `docker compose down -v`. e2e and load resets stop `api` and `worker`, run `migrate --reset`, `FLUSHDB` Redis, then
  start them again. Int tests use `resetDb()` + Redis flush (tasks T010).

## 17. Risks kept (with trigger)
| Risk | Trigger | Effect | Handling |
|---|---|---|---|
| Redis down or memory full | infrastructure | rate limits and login counters off; pages from DB (slower) | nginx limits remain; alarm on `/admin/health` |
| Promotion capped (> 50 deleted waitlisters at the head, or capacity + > 50) | admin bulk actions | ≤ 10 s with a free seat and a waitlist; new sign-ups still waitlisted | sweeper |
| Password-change response lost | network after commit | user logs in with the new password | documented |
| user-deletion consumer failing 24 h | infrastructure | deleted user's seats held | dead row on dashboard, admin retry |
| Laptop k6 numbers | always | indicative only | machine and settings in `docs/LOAD_TEST.md` |
| One instance's `raise_floor` and `DEL` both fail while Redis answers others | infrastructure | that page may be stale until the instance's next Redis call (epoch INCR) or the outbox repair; ≤ 60 s worst case | recorded |
| Plain log out keeps the token valid until `exp` | shared computer | token reuse ≤ 12 h | "log out everywhere"; README |
| All browsers behind one Docker Desktop IP | local demo | per-IP limits shared | README; `e2e` / `load` profiles |
| Scope far above the brief's 3 h | always | time | README states real time; *expected* 30–40 h for 148 tasks |

## 18. Load tests (k6)
`scripts/load-run.mjs <scenario>` (host) drives each run: stop `api` and `worker`; `docker compose -f docker-compose.yml
-f docker-compose.load.yml run --rm --no-deps api node dist/load/setup.js <scenario>` (resets the DB, `FLUSHDB`s Redis,
creates the scenario's events and users, writes tokens to the shared volume `load-data`); start `api` and `worker`;
wait for `/api/health`; run k6; drain; run the checks. The load override sets `NODE_ENV=load` (reset allowed for
`test`, `e2e`, `load`) and `RATE_LIMIT_PROFILE=${LOAD_PROFILE:-load}`, and mounts `./load` on `db` and the k6
containers; `web` joins the load network; k6 (`grafana/k6`, plain JS) reads them with `open()`. Each scenario starts from a
fresh DB. Scenario checks: `check-l1`, `check-l2`, `check-l4`, `check-lag` (TypeScript through the ORM in `api/src/load/`, run as `node dist/load/<name>.js`; no SQL files, §20; user 2026-12-20). After each run, once the
outbox has drained (`pending_deliveries = 0` everywhere):
`docker compose -f docker-compose.yml -f docker-compose.load.yml run --rm --no-deps api node dist/load/check-invariants.js` (and `check-lag` for L7) must report
0 violations, and `docker compose -f docker-compose.yml -f docker-compose.load.yml run --rm --no-deps api node dist/load/check-cache.js` must report 0 mismatches.
| Scenario | Load | Pass |
|---|---|---|
| L1 hot burst | 2,000 users sign up for one event (capacity 500) within 1 s, contract retry rule | 500 CONFIRMED, 1,500 WAITLISTED, positions 1–1,500 (`check-l1`), every request ends 200/201 within 3 retries, p95 end-to-end < 20 s (*expected* drain 8–16 s) |
| L2 cancel storm | setup = L1 end state; 300 confirmed cancel while 500 new users sign up | confirmed = 500, promotions = 300, new users all behind the old waitlist |
| L3 mixed | ramp to 2,000 users over 10 min across 50 events (70% view, 15% sign up, 10% cancel, 5% create) | invariants; no 5xx except 503 |
| L4 retry storm | 1,000 users send the same sign-up 3× with one key | 1 row per user, replays marked |
| L5 polling | 2,000 users poll event page + notifications | event page p95 < 300 ms; 304 share reported |
| L6 limits | profile `limits` (`LOAD_PROFILE=limits node scripts/load-run.mjs L6`): 500 logins in 10 s from 5 source IPs (5 k6 containers) | over-limit requests get 429 + `Retry-After` |
| L7 lag | runs inside L3 (same run) | `check-lag`: p95(`created_at − occurred_at`) < 5 s, 0 dead |
| L8 soak | 500 users, 30 min mixed | API/worker memory and DB connections flat (`load/sample-stats.mjs` samples each api / worker container's cgroup `memory.stat` `anon` and `pg_stat_activity` each minute; pass = anon memory growth < 10% from minute 5 to 30, connections ≤ budget) |
| L9 admin mix | L3 + 5 admins: capacity up/down, remove, cancel events, disable/delete users, bulk | invariants; 0 false 412; no 5xx except 503 |
`api/src/load/check-invariants.ts` (MikroORM only, §20; user decision 2026-12-20: "TS through ORM") returns the violations for: counters = row counts; ≤ 1 active row per (event, user);
confirmed ≤ capacity; `waitlist_count > 0 ⇒ confirmed_count = capacity` for events not started; positions contiguous; promotions with
`freed_by` point to a CANCELLED row (null only for CAPACITY_INCREASE and SWEEPER); no DELETED user CONFIRMED on a not-started
event; no delivery undelivered and not dead older than 60 s; `done_at IS NOT NULL ⇔ pending_deliveries = 0`.
`check-cache.ts`: for every event, `event:{id}` absent, or `e = epoch`, `v ≥ floor`, data equal to the DB row.

## 19. Consistency matrix (concurrent actors; each row is a test in `api/test/int/consistency.int-spec.ts`)
| # | Actor A | Actor B | Risk | Guard |
|---|---|---|---|---|
| CT-1 | sign-up | sign-up (same event) | overbooking | event lock + CHECK |
| CT-2 | sign-up | sign-up (same user) | duplicate spot | partial unique index |
| CT-3 | cancel | cancel (same row) | double promotion | event lock, CANCELLED check |
| CT-4 | cancel | sign-up | seat jump | waitlist rule (§6) |
| CT-5 | admin capacity down | sign-ups | below confirmed | lock, CHECK, 409 |
| CT-6 | admin capacity up | cancel | double promotion | lock, promote(n) |
| CT-7 | admin cancel event | sign-ups / cancels | writes after cancel | lock, status check |
| CT-8 | admin remove | self cancel | double free | lock, CANCELLED check |
| CT-9 | admin edit | admin edit | lost update | `details_version` 412 |
| CT-10 | admin edit | sign-ups | false 412 | `details_version` ≠ `version` |
| CT-11 | user delete | promotion | seat to a deleted user | user `FOR SHARE` vs `FOR UPDATE`, C20 |
| CT-12 | user-deletion consumer | same delivery redelivered | double free | skip CANCELLED |
| CT-13 | user disable | that user's in-flight write | write after revoke | actor re-check in tx |
| CT-14 | admin A disables B | admin B disables A | 0 admins | one user lock batch, ACTIVE count, no 40P01 |
| CT-15 | promotion with 2 admins waitlisted | last-admin check | deadlock | one user lock batch by id, no 40P01 |
| CT-16 | relay | relay | double dispatch | SKIP LOCKED + lease, inbox |
| CT-17 | ack | ack (same event) | `done_at` never set | `pending_deliveries` row update |
| CT-18 | admin retry dead | relay / retention | lost retry | `done_at = NULL`, `pending + 1` |
| CT-19 | idempotent request | same key in parallel | double effect | claim, token-guarded COMPLETED in the effect tx |
| CT-20 | slow request loses lease | take-over | duplicate effect | 0 rows → rollback |
| CT-21 | cache refill (slow reader) | write | stale cache | floor + version CAS |
| CT-22 | Redis outage | writes | stale after recovery | epoch |
| CT-23 | retention | live rows | deleting live data | only `done_at` > 7 d; leases checked |
| CT-24 | sweeper on 2 workers | promotion | double run | `job_lease` row + event lock |
| CT-25 | capped promotion | sign-up during the gap | seat jump | sign-up rule `waitlist_count = 0` |
| CT-26 | relay lease expires mid-dispatch | second relay acks too | double decrement | guarded ack, lease renewed per dispatch |
| CT-27 | admin adds user U | admin deletes U | DELETED user CONFIRMED | target in the user lock batch, re-checked |
| CT-28 | effect committed | response building fails | retry runs the effect twice | committed key never deleted |
| CT-29 | effect committed | COMMIT ack lost | retry runs the effect twice | release guarded by `IN_PROGRESS` |
| CT-30 | `bulk-remove` mixing CONFIRMED, CANCELLED and other-event rows | — | wrong item codes | item result = single-route answer |
Test hooks: `api/src/shared/infrastructure/test-hooks.ts` exposes named pause points (`afterDbReadBeforeRefill`,
`beforeCommit`, `afterAuditInsert`, `beforePromotionUserLock`, `beforeDispatch`, `afterCommitBeforeResponse`,
`afterTargetRead`, `afterClaimConflict`, `afterCommit` — the last two added 2026-12-19 for T016 without raw SQL) that are no-ops unless `NODE_ENV=test`. A pause can be scoped to one instance
(`pause(point, {instance})`, e.g. `relay-b`) and is one-shot unless told otherwise.

## 20. Data access: no raw SQL (user decision 2026-12-19)
User: "Không cho phép bất cứ row query nào ở trong cái project nha" (no raw SQL query anywhere in the project). Decided
2026-12-19: schema = generated migrations, raw SQL only there; advisory locks → lease rows through the ORM.
- All reads and writes go through MikroORM entities, `EntityManager` and `QueryBuilder`. No `execute()`, `raw()`, knex
  or SQL strings in application, infrastructure or test code.
- Row locks: `LockMode.PESSIMISTIC_WRITE` (`FOR UPDATE`), `PESSIMISTIC_READ` (`FOR SHARE`),
  `PESSIMISTIC_PARTIAL_WRITE` (`FOR UPDATE SKIP LOCKED`, relay claims), with `orderBy: { id: 'asc' }`.
- Counters (`confirmed_count`, `waitlist_count`, `next_seq`, `pending_deliveries`, `version`) change on the entity
  loaded under its row lock, then flush; guarded state changes (COMPLETED by `lease_token`, ack / fail / dead) use
  `nativeUpdate(where, data)` and read the affected-row count.
- Idempotency claim: `QueryBuilder.insert(...).onConflict(['userId', 'key']).ignore()`; inbox the same.
- Timeouts: pg connection `options` per pool (`-c lock_timeout=… -c statement_timeout=… -c
  idle_in_transaction_session_timeout=…`), not `SET LOCAL`.
- Schema: entities are the source; `Migration20261219000000_init.ts` is generated by `mikro-orm migration:create`, then
  the parts decorators cannot express are added in that file: `pg_trgm`, GIN trigram indexes, partial indexes, CHECKs,
  the `admin_audit_no_change` trigger. Migration files are the only place with SQL.
- Job locks: table `job_lease` (data-model.md), see §7 "Scheduled jobs". Migrations: one runner (compose one-shot
  `migrate`), no lock.
- Tests: `resetDb()` = `orm.schema.clearDatabase()`; factories persist entities; assertions read entities.
