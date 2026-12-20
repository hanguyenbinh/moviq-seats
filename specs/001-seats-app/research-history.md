> **Archive — not authoritative.** Review history of the design (cycles 1–3 + analysis). The current design is `research.md`.

# Research and design decisions: Seats (001-seats-app)

**Sections 27 and 28 (doubt-review corrections) supersede any earlier line they name; §28 wins over §27.**

This file holds the detailed design (Phase 0 of `speckit-plan`). `plan.md` is the summary in the project's plan
format; `data-model.md` and `contracts/api.md` hold the schema and the API. Section numbers below are cited from them.

**Spec**: `specs/001-seats-app/spec.md` · **Date**: 2026-12-19
**Decisions (U 2026-12-19)**: NestJS + PostgreSQL + React; simple auth; clean code + clean architecture;
idempotency and transactional outbox implemented carefully; standard choices for basic rules.

## 1. Summary
A modular monolith: one NestJS **api** process and one **worker** process (same codebase), PostgreSQL, and a React
(Vite) **web** app. Everything starts with `docker compose up --build`.
- Seat correctness: a per-event row lock, inside one transaction, for both sign-up and cancel+promote.
- Retries: `Idempotency-Key` on every state-changing call that matters.
- Events: a transactional outbox → relay in the worker → idempotent consumers (in-app notifications).

## 2. Architecture decision: no microservices
| Question | Answer |
|---|---|
| Does the domain need separate services? | No. The core invariant (confirmed ≤ capacity, a freed seat promotes exactly one person) spans Event + Registration and must commit atomically. Splitting them means sagas or distributed locks for no gain. |
| Scale? | One event's sign-ups serialize on its row lock; different events run in parallel. One Postgres handles far more than this app needs. |
| What we do instead | Modular monolith with strict module boundaries (identity, events, notifications) and clean-architecture layers. Modules talk only via application ports or outbox events, so notifications could move to its own service later by changing the relay transport only. |
| Separate process | `worker` runs the outbox relay, so slow consumers never block API requests or hold DB transactions. |

## 3. Standard designs used
| Problem | Standard | Where |
|---|---|---|
| Overbooking | Pessimistic lock `SELECT … FOR UPDATE` on the event row inside one transaction | `PgEventRepository.getForUpdate` |
| Lost/double promotion | Cancel + promote in the same transaction under the same lock; rule lives in the aggregate | `Event.cancel()` |
| Invariants | DDD aggregate: `Event` (capacity + `confirmed_count` + `waitlist_count`) decides confirm / waitlist / promote; `Registration` is a separate entity loaded one at a time (the caller's, or the first waitlisted). Small aggregate = short lock (§15) | `events/domain` |
| Duplicate sign-up | Aggregate check + partial unique index `(event_id, user_id) WHERE status <> 'CANCELLED'` | domain + migration |
| Waitlist position | Derived, never stored: 1 + count of WAITLISTED rows before mine by `(created_at, id)` (index-only count) | `RegistrationReadRepository.positionOf()` |
| Retries | Idempotency-Key (IETF draft / Stripe style), response stored in the **same** transaction as the effect | `common/idempotency` |
| Reliable events | Transactional outbox, relay with `FOR UPDATE SKIP LOCKED`, at-least-once, backoff, dead-letter after N attempts | `common/outbox` + `worker` |
| Duplicate delivery | Idempotent consumer (inbox table, unique `(consumer, event_id)`) | `notifications` |
| Auth | bcrypt + JWT bearer (HS256, 12 h), Nest guard | `identity` |
| Errors | Stable codes `{ code, message }`; domain errors mapped to HTTP in the web layer only | `*/web/http-errors.ts` |

## 4. Layers and folders (api)
```
api/src/
  shared/            # kernel: Clock, Uuid, DomainEvent, Result/errors base (no framework)
  identity/          # register, login, current user
  events/            # events + registrations (one aggregate)
  notifications/     # outbox consumer + read API
  common/            # cross-cutting infrastructure: db (MikroORM), unit-of-work, idempotency, outbox
  worker.ts          # bootstraps relay only
  main.ts            # bootstraps HTTP only
each module:
  domain/            # entities, value objects, domain events, domain errors — pure TS
  application/       # use cases (one class per use case) + ports (interfaces)
  infrastructure/    # MikroORM repositories implementing ports, mappers persistence ↔ domain
  web/               # controllers, DTOs (class-validator), presenters, error → HTTP mapping
```
Dependency rule: `web → application → domain`; `infrastructure → application/domain`; domain imports nothing
outside `domain/` and `shared/`. Enforced by `dependency-cruiser` rules run in tests (`npm run arch`).

**Use cases**: `RegisterUser`, `LoginUser`, `CreateEvent`, `SignUpForEvent`, `CancelRegistration`,
`GetEventPage`, `GetEventManageView`, `ListEvents`, `ListMyNotifications`, `HandleRegistrationEvent` (consumer).
**Ports**: `UserRepository`, `EventRepository`, `UnitOfWork`, `OutboxWriter`, `IdempotencyStore`,
`PasswordHasher`, `TokenService`, `Clock`, `NotificationRepository`, `InboxRepository`.

## 5. Data model
Moved to `data-model.md` (single source; this section is kept only for its number).

## 6. API (prefix `/api`)
Moved to `contracts/api.md` (single source).

## 7. Core flows
**Idempotent command (interceptor + use case)**
1. DTO validation runs first; a 400 for a bad body is not stored (the client fixes the body, keeps the key).
   No key → 400 `IDEMPOTENCY_KEY_REQUIRED`. Key must be 1–255 chars.
   Hash = HMAC-SHA256(server secret; method + route template + path params + normalised query + canonical JSON body + If-Match) (§27.19, §28.12). Scope = (user_id, key).
2. **Claim** (own short transaction): `INSERT (…, status IN_PROGRESS, locked_until = now() + 30 s) ON CONFLICT DO NOTHING`.
   If the row exists:
   - hash differs → 422 `IDEMPOTENCY_KEY_MISMATCH`;
   - `COMPLETED` → replay stored status + body, header `Idempotent-Replayed: true`;
   - `IN_PROGRESS` and `locked_until > now()` → 409 `IDEMPOTENCY_IN_PROGRESS` (+ `Retry-After: 1`);
   - `IN_PROGRESS` and the lease expired (the first request crashed) → take it over with
     `UPDATE … SET locked_until = now() + 30 s WHERE … AND locked_until <= now()` (only one retry wins) and run.
3. **Success**: the use case runs in the business transaction; in the **same** transaction the key row becomes
   `COMPLETED` with the response. Effect and stored response commit together or not at all.
4. **Domain error** (e.g. `EVENT_STARTED`, `NOT_SIGNED_UP`): the business transaction rolls back; then a new short
   transaction stores the error response as `COMPLETED`, so a retry gets the same answer.
5. **Unexpected error** (500, DB down): delete the `IN_PROGRESS` row (best effort) so the client may retry; if that
   delete also fails, the 30 s lease frees it.
6. A replay returns the response as it was then (e.g. waitlist position at that time), not the current state —
   standard Idempotency-Key semantics; the UI refetches the event page after every action anyway.
7. Keys expire after 24 h (cleanup job in the worker).

**Sign up (use case, inside the UoW transaction)**
1. `SET LOCAL lock_timeout = '5s'` (§28.1); `eventRepo.getForUpdate(id)` → locks **only the event row** and reads its
   counters (O(1), no list of registrations is loaded) → `Event` aggregate; plus `findActive(eventId, userId)`.
   Lock not granted in 5 s → 503 `BUSY_RETRY` + `Retry-After: 1`; the web retries with the **same**
   Idempotency-Key, so the retry is safe (§15).
2. `event.signUp(user, clock.now())` → returns `RegistrationConfirmed` or `RegistrationWaitlisted`, or `AlreadySignedUp`, or throws `EventStarted`.
3. Save aggregate; `outbox.add(domainEvents)`; idempotency record → COMPLETED; commit.

**Cancel** — same shape: `event.cancel(userId, now)` marks CANCELLED; if it was CONFIRMED and the waitlist is
not empty, promotes the first and emits `RegistrationCancelled` + `RegistrationPromoted` (+ promotion row).

**Outbox relay (worker, every 500 ms)**
1. **Claim** _(columns superseded: the same steps run on `outbox_delivery` rows, `delivered_at`/`dead_at`, batch 200 — §28.6, §29.5)_ (short transaction): select up to 50 rows with `published_at IS NULL AND dead_at IS NULL AND
   available_at <= now()` and **no older unpublished row for the same `aggregate_id`** _(superseded: §27.1)_ (keeps per-event order:
   _(superseded: deliveries are claimed from `outbox_delivery` `ORDER BY available_at FOR UPDATE SKIP LOCKED`, no per-aggregate order — §27.1, §28.6, §29.5)_;
   set `available_at = now() + 30 s` (lease); commit. Two workers never claim the same row.
2. **Dispatch** each row outside that transaction through the `EventPublisher` port (implementation: in-process
   handler registry; swapping to Redis/Kafka changes only this adapter).
3. Success → `published_at = now()`. Failure → `attempts + 1`, `last_error` (truncated, no secrets),
   `available_at = now() + min(2^attempts s, 5 min)`; after 8 attempts → `dead_at` + an error log. A dead delivery
   blocks nothing (§27.1); it shows in `GET /admin/health` as `outboxDead`.
4. A worker that crashes mid-dispatch → the lease expires → another worker re-delivers (at-least-once), so every
   consumer is idempotent.
5. Published rows older than 7 days are deleted by the worker (retention).

**Consumer `NotificationsHandler`** (one transaction per event; inbox is for DB-only consumers, §27.2): insert `inbox(consumer, event_id)`; if conflict
→ skip; else insert the notification. Both in one transaction.

Events: `EventCreated`, `RegistrationConfirmed`, `RegistrationWaitlisted`, `RegistrationCancelled`,
`RegistrationPromoted` — payload `{v: 1, eventId, eventTitle, startsAt, registrationId, userId, position?, occurredAt}`.
The title and start time travel in the payload (event-carried state), so the consumer writes the notification
without reading other modules' tables. The position is the one at that moment ("You are #3 on the waitlist").
`EventCreated` has no consumer yet; it is recorded so a later consumer (e.g. a calendar sync) needs no code change here.

## 8. Web app
- Sign-up form follows the brief ("enters their name and email"): it shows name and email, filled in from the
  account and read-only; a logged-out visitor clicking "Sign up" goes to Login/Register and comes back to the event.
  The README states this change from the brief and why (identity is needed for safe cancel, duplicates, notifications).
- Times: the API stores and returns UTC ISO-8601; the browser shows local time; the create form sends the local
  time converted to UTC. "Event started" compares with the server `Clock` (UTC).
- React 18 + Vite + React Router + TanStack Query; pages: Events, Login, Register, Create event, Event page,
  Manage (owner), Notifications (bell with unread count, polls every 15 s, §15 B3).
- A fresh `Idempotency-Key` (`crypto.randomUUID()`) per user action, reused by automatic retries of that action;
  buttons disabled while pending (no double submit).
- Token in `localStorage` as a Bearer header (trade-off in README); log out only on error code `UNAUTHENTICATED` (§27.15).

## 9. Tests (and why)
Three layers (U 2026-12-19: "unit test, end-to-end test, integration test … cover over 95%"):
- **Unit** (Jest, no DB): domain aggregate + every use case with in-memory fakes of the ports; web DTO/error mappers; web app components with Vitest + Testing Library.
- **Integration** (Jest, real Postgres `seats_test` via compose): repositories, locking, idempotency, outbox relay, consumers, HTTP through Nest (supertest).
- **E2E** (Playwright, against the full compose stack): register → create event → sign up → waitlist → cancel → promotion + notification; login error; owner manage view; double-click sign-up makes one spot.
- **Coverage gate**: api and web each fail under 95% lines, statements, functions and branches (`coverageThreshold` in Jest, `thresholds` in Vitest). Only bootstrap files (`main.ts`, `worker.ts`, migrations, seed entry) are excluded, each listed with its reason.
- **Rules for tests**: each test is named after the scenario/FR it covers; bug fixes start with a red test; a test must be seen failing once (break the code briefly) before it counts; no skipped tests.
- One command runs all: `npm run test:all` (unit → integration → e2e → coverage report).
Table below lists the tests that matter most and why; the coverage gate covers the rest.
| # | Test | Why |
|---|---|---|
| D1–D5 | `Event` aggregate: confirm / waitlist / duplicate / cancel promotes FIFO / cancel waitlisted / started | rules in isolation, fast |
| T1 | 20 parallel sign-ups, capacity 5 → 5 confirmed, 15 waitlisted, positions 1..15 | overbooking |
| T2 | parallel cancels + sign-ups → confirmed ≤ capacity; promotions = cancels that had a waitlist | promotion races |
| T3 | same key twice (sequential) → one registration, same body, `Idempotent-Replayed` | idempotency |
| T4 | same key, two parallel requests → one 201/one 409 `IDEMPOTENCY_IN_PROGRESS` (or replay); one row | idempotency race |
| T5 | same key, different body → 422; missing key → 400 | idempotency misuse |
| T6 | sign-up writes exactly one outbox row in the same transaction; a forced rollback writes none | outbox atomicity |
| T7 | relay: handler fails twice then succeeds → delivered, attempts=2; 8 failures → dead | retries |
| T8 | two relays in parallel → each event dispatched once per run (SKIP LOCKED) | concurrency of the relay |
| T9 | same event delivered twice → one notification | idempotent consumer |
| T10 | auth: register / duplicate email / wrong password / missing token | auth basics |
| T11 | privacy: public page has no emails; manage 403 for non-owner | privacy |
| T12 | validation: capacity 0, non-integer, past start, missing title | input |
| A1 | architecture rules (dependency-cruiser) | clean architecture stays clean |

## 10. Security and performance
bcrypt cost 10; JWT secret from env (dev default only in compose); no secrets/passwords/tokens in logs;
global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`; ORM/parameterised SQL only; owner check
on manage; cancel acts only on the caller's own registration; rate limits per §16;
no external call inside any transaction; every list paginated (attendees / waitlist / notifications: cursor on `(created_at, id)`, 50 per page, max 100).

## 11. Seed
Users `admin@seats.test` (ADMIN), `organizer@seats.test`, `alice@…`, `bob@…`, `carol@…` (test passwords in README).
Events: "Intro to TypeScript" (capacity 3: 3 confirmed + 1 waitlisted), "Product Demo Night" (capacity 20). Seed goes
through the use cases, so outbox rows and notifications are created the real way. Idempotent: users upserted by email,
events by fixed ids, registrations skipped when present (§27.17); run by the one-shot `migrate` service.

## 12. Time budget (honest)
The brief asks for at most 3 hours. Auth, clean architecture, idempotency and the outbox are user requirements
and take this to about 8–10 hours; rate limiting, versioning and the k6 stress suite (§15–§18) add ~4–5 hours, so
**about 18–22 hours** in total (the 95% branch coverage on the web app and the Playwright suite are the largest
parts). The README states the real time and why the scope is larger.

## 12b. Startup order (compose)
`db` and `redis` healthy → one-shot `migrate` service runs migrations + seed under `pg_advisory_lock` and exits →
`api` ×2 and `worker` ×2 start (`depends_on: migrate: condition: service_completed_successfully`) → `web` starts after
`api` is healthy (`GET /api/health`). Only `migrate` migrates and seeds, so replicas never race (§27.17).

## 13. Not in scope
Real email/SMS, password reset, event edit/delete, roles, refresh tokens, payments, public deployment, microservices.

## 14. Review log (2026-12-19)
Findings from the review of this plan; all fixed above.
| # | Finding | Fix |
|---|---|---|
| R1 | Idempotency: a domain error was "stored as COMPLETED" inside the business transaction, but that transaction rolls back, so nothing would be stored | Store the error response in a new short transaction after the rollback (§7 step 4) |
| R2 | Idempotency: a crash after the claim left the key `IN_PROGRESS` for 24 h → every retry got 409 | Lease `locked_until` (30 s) + take-over of an expired lease (§7 step 2) |
| R3 | Idempotency: a 400 for a bad body would burn the key | Validation runs before the claim; 400 is not stored (§7 step 1) |
| R4 | Outbox: retries with backoff could deliver a later event of the same event before an earlier one | Claim skips rows that have an older unpublished row of the same aggregate (§7 relay step 1) |
| R5 | Outbox: the relay text debated itself ("outside? No —") | Rewritten as claim / dispatch / ack steps with a lease |
| R6 | Outbox: no transport port; "outbox" without a publisher boundary | `EventPublisher` port, in-process adapter (§7 relay step 2) |
| R7 | Outbox: no retention, dead letters invisible | 7-day retention; dead count in `/health` + error log |
| R8 | Consumer needed the event title from another module's table | Title and start time in the payload |
| R9 | Unused `event.version` column | Removed |
| R10 | Brief says the attendee "enters their name and email"; accounts replace that | Form still shows name + email (from the account); README explains the change |
| R11 | Time zones not defined | UTC in API, local time in the browser (§8) |
| R12 | Startup races (migrate/seed by two processes) | One-shot `migrate` service migrates and seeds under an advisory lock; replicas start after it (§12b, §27.17) |
| R13 | 6–7 h estimate too low for 95% coverage + e2e | 8–10 h, stated in README |

## 15. Load: 1,000–2,000 users at the same time
Numbers below are **expected** (to be measured by §18), not facts.

### 15.1 Bottlenecks, in the order they would hit
| # | Bottleneck | Why it hurts | Fix in this plan |
|---|---|---|---|
| B1 | **Hot event row.** All sign-ups/cancels of one event wait on its row lock | 2,000 people on one event run one after another | Keep the locked work tiny: lock 1 row, read counters, 1–3 writes. No loading of all registrations (the first plan did, O(n) under the lock). Expected ~3–6 ms per transaction → ~150–300 sign-ups/s per event; a burst of 2,000 drains in ~7–14 s |
| B2 | **DB connection pool starvation.** Requests waiting on B1 hold pool connections; other events and reads then wait too | One hot event would freeze the whole API | Pools per API instance: write 20 + read 10; acquire timeout 10 s; `lock_timeout 5s`; per-event admission 8 (§28.1) → 503 `BUSY_RETRY` + `Retry-After`; the web retries with the same Idempotency-Key (safe, §29.1). Postgres `max_connections` 100 ≥ 2 API × 30 + worker 10 + migrate 1 + spare (71) |
| B3 | **Polling reads.** 2,000 users × event page + notifications every 5 s ≈ 400–800 req/s | More load than the writes | Event page `ETag` = `event.version` → `304 Not Modified` without reading lists; notifications poll every 15 s with `If-None-Match`; lists paginated (50) |
| B4 | **bcrypt on login** (~60–80 ms CPU each, libuv pool of 4) | 2,000 logins at once queue for ~30 s | Async bcrypt, `UV_THREADPOOL_SIZE=8`, rate limit on `/auth/*`; JWT lasts 12 h so logins are rare; load tests use pre-issued tokens for the sign-up scenarios and a separate login scenario |
| B5 | **One Node process = one CPU** | JSON, JWT checks, validation become CPU-bound around ~1–2k req/s | 2 API replicas behind nginx (`deploy.replicas: 2`); rate-limit state in Redis so limits hold across replicas |
| B6 | **Outbox backlog.** 2,000 sign-ups → 2,000+ events; 50 per 500 ms = 100/s → 20 s lag | Notifications arrive late | Batch 200, poll again at once while the batch is full, 2 worker replicas (SKIP LOCKED makes them safe); deliveries only for subscribed consumers (§29.5); target lag p95 < 5 s |
| B7 | **Idempotency claim = one extra write per command** | +1 round trip | PK lookup/insert, ~1 ms; accepted |
| B8 | **Table growth** (outbox, idempotency keys, notifications) | Slower scans, vacuum load | Retention jobs (§7), partial indexes only on unpublished rows |

### 15.2 Why not optimistic locking (version check) for seats
With 2,000 users on one event, an optimistic check (`UPDATE … WHERE version = ?`) fails for almost everyone
and causes a retry storm: more load and unfair order. For a **hot counter** the standard is a pessimistic row
lock (or an atomic conditional update) with a short transaction. `version` is still kept (§17) for ETags and
for future low-contention edits.

### 15.3 Targets (checked by the load tests)
- Correctness: 0 overbooking, 0 duplicate active spots, waitlist positions contiguous, promotions = cancels that had a waitlist.
- Errors: 0 responses 5xx other than `503 BUSY_RETRY`; every 503 later succeeds on retry with the same key.
- Latency (laptop, docker): sign-up p95 < 1.5 s at a 2,000-user burst on one event; event page p95 < 300 ms at 2,000 pollers.
- Outbox lag p95 < 5 s.

## 16. Rate limiting
Standard: token-bucket / sliding-window limits at two layers, shared state, `429` + `Retry-After` + `RateLimit-*` headers.
| Layer | Rule | Key | Limit |
|---|---|---|---|
| nginx (edge) | `limit_req` + `limit_conn` | client IP | 20 req/s, burst 40; 50 open connections |
| API global | `@nestjs/throttler` with Redis storage | IP | 300 req/min |
| `/auth/register` | throttler | IP | 5 / 10 min |
| `/auth/login` | throttler | IP | 10 / min |
| `/auth/login` failures | counter in Redis | lower(email) | 5 failures / 15 min → `429 TOO_MANY_ATTEMPTS` (slows brute force without locking the account) |
| `POST /events` | throttler | user id | 10 / min |
| sign-up / cancel | throttler | user id | 30 / min |
- Redis (new service in compose) because limits must hold across 2 API replicas; if Redis is down the API
  **fails open** for the rate limiter (logs an error) so a Redis outage does not take the app down; nginx limits still apply.
- Load tests raise the limits through env (`RATE_LIMIT_PROFILE=load`), and one scenario checks that limits do trigger.
- Error code `RATE_LIMITED`; the web shows "Too many requests, try again in N s".

## 17. Database versioning, concurrency control, deletion
**Schema versioning (migrations)**
- MikroORM migrations, one file per change, numbered by timestamp, committed to git, never edited after they are
  merged (a fix is a new migration); each has a working `down`.
- Applied by `api` at start, inside a Postgres advisory lock (`pg_advisory_lock`), so 2 API replicas never run them twice.
- Changes follow expand → migrate → contract (add column, backfill, switch code, drop later).
- A test runs all migrations up, then down, then up on an empty database.

**Row versioning (concurrency control)**
| Data | Write pattern | Control |
|---|---|---|
| `event` seat counters | hot, many writers | pessimistic row lock, short transaction (§15.2); `version` +1 per change |
| `event` details | no edit in v1 | `version` → `ETag`; a future `PATCH` must send `If-Match` (optimistic, 412 on mismatch) |
| `registration` status | changes only under the event lock | covered by the event lock; DB partial unique index as safety net |
| `idempotency_key` | claim race | `INSERT … ON CONFLICT DO NOTHING` + lease update with a `WHERE` guard |
| `outbox_event` | several workers | `FOR UPDATE SKIP LOCKED` + lease |

**Deletion**
- Business data is never hard-deleted: a cancelled sign-up is a `CANCELLED` row (keeps history, positions and
  promotion records correct). Events have no delete in v1; if added later it is a soft delete (`deleted_at`) that
  closes sign-ups and emits `EventCancelled` through the outbox.
- Users: no delete in v1 (would need anonymisation of name/email while keeping registration rows).
- Only technical rows are hard-deleted by retention jobs: idempotency keys after 24 h, published outbox rows after 7 days.

## 18. Stress / load tests (k6)
Tool: **k6** (open source, scripts in JS, thresholds fail the run). Folder `load/`; run with
`docker compose -f docker-compose.yml -f docker-compose.load.yml run --rm k6 run /scripts/<scenario>.js`.
Setup script `load/setup.ts` creates N users directly through the use cases and writes their JWTs to a file, so
bcrypt does not dominate the sign-up scenarios. After each run `load/check-invariants.sql` runs and fails the job if
any invariant breaks.
| Scenario | Load | Checks |
|---|---|---|
| L1 hot-event burst | 2,000 users sign up to **one** event (capacity 500) within 1 s (`shared-iterations`) | exactly 500 confirmed, 1,500 waitlisted with positions 1..1,500, no duplicates, only 201/200/503, p95 sign-up |
| L2 cancel storm | after L1: 300 confirmed cancel while 500 new users sign up | confirmed = 500 at the end, promotions = 300, no 5xx |
| L3 mixed traffic | ramp 0 → 1,000 → 2,000 users over 10 min across 50 events: 70% view event, 15% sign up, 10% cancel, 5% create event | invariants on all 50 events, p95 per route, error rate < 1% |
| L4 retry storm | 1,000 users each send the same sign-up 3× with one key (some in parallel) | exactly 1 registration per user; replays marked `Idempotent-Replayed` |
| L5 polling | 2,000 users poll event page + notifications | p95 < 300 ms, share of 304 responses |
| L6 login burst | 500 logins in 10 s | p95 login, CPU of API; rate limiter returns 429 for the over-limit IPs |
| L7 outbox lag | measure time from sign-up commit to notification row during L3 | p95 lag < 5 s, 0 dead rows |
| L8 soak | 500 users, 30 min mixed | no memory growth in API/worker, no connection leaks, table sizes stable |
| L9 mixed with admin | L3 traffic + 5 admins in parallel: capacity up/down, remove attendees, cancel events, disable/delete users, bulk actions (SC-003) | invariants pass, 0 false 412, every 409/412 is a real conflict, no 5xx other than 503 `BUSY_RETRY` |
Invariant SQL (run after every scenario):
`confirmed_count = count(CONFIRMED)` per event; `confirmed_count <= capacity`; `waitlist_count = count(WAITLISTED)`;
no `(event_id, user_id)` with 2 active rows; `confirmed_count = capacity` whenever waitlist is not empty;
every `promotion` points to a CANCELLED `freed_by` row; no outbox row unpublished older than 60 s after the run.
Results go to `docs/LOAD_TEST.md` (machine, settings, numbers, what was changed after each run).

## 19. Review log, round 2 (2026-12-19)
| # | Finding | Fix |
|---|---|---|
| R14 | The aggregate loaded every active registration under the lock → O(n) work while holding the hot lock | Counters on `event`; load only the needed registration (§3, §7, §15 B1) |
| R15 | No lock timeout → a hot event could hold every pool connection and freeze the API | `lock_timeout 5s`, pool acquire timeout, 503 + safe retry (§15 B2, §28.1) |
| R16 | Event page and notifications polling would dominate load at 2,000 users | ETag from `version`, 304, slower notification polling, pagination (§15 B3) |
| R17 | Per-event lists unbounded ("small" was an assumption) | Cursor pagination, 50 per page |
| R18 | Rate limit only on `/auth/*`, in-memory (wrong with 2 replicas) | Two layers, Redis-backed, per IP / user / email (§16) |
| R19 | No schema versioning rules; migrations could race with 2 replicas | Migration rules + advisory lock + up/down test (§17) |
| R20 | No row-version / concurrency-control matrix | §17 table; `version` column back for ETag/If-Match |
| R21 | `citext` needs an extension | Unique index on `lower(email)` |
| R22 | bcrypt silently ignores bytes after 72 | Password max 72 bytes (validation) |
| R23 | Outbox order by timestamp can tie | `bigserial` id order |
| R24 | No DB-level guard against overbooking | `CHECK (confirmed_count between 0 and capacity)` |
| R25 | No correlation id across request → outbox → consumer | Request id (pino structured logs) stored in outbox `payload.meta.correlationId` |
| R26 | JWT cannot be revoked; secret strength unchecked | Documented trade-off (12 h expiry); boot fails if `JWT_SECRET` < 32 chars outside dev |
| R27 | Graceful shutdown not defined | API stops accepting, finishes in-flight (10 s); worker finishes the current batch, leases cover the rest |

## 20. Redis cache (U 2026-12-19: "use Redis for data that is read often … must be implemented carefully … data consistency")
**Standard:** cache-aside. PostgreSQL stays the **only source of truth**; Redis holds copies that may be dropped
at any time. The write path invalidates **after commit**, the read path refills.

### 20.1 What is cached, and what is not
| Key (prefix `seats:v1:`) | Content | TTL | Why |
|---|---|---|---|
| `event:{id}` | public summary: title, start, capacity, counters, `version`, status | 60 s ± 10% jitter | hottest read (event page, polling) |
| `event:{id}:v{version}:attendees:{cursor}` / `…:waitlist:{cursor}` | one page of names (+ positions) | 60 s | lists are read far more than written; the version in the key means a new version never reads an old page |
| `events:upcoming:g{gen}:{cursor}` | event list page | 30 s | home page — keyed by a list generation (§27.6) |
| `event:{id}:none` | "not found" marker | 30 s | stops repeated DB hits for unknown ids (cache penetration) |
| `user:{id}:auth` | `{status, tokenVersion, role}` | 5 min | checked on **every** authenticated request (§21.3) |
| `ratelimit:*`, `loginfail:*` | counters | per rule | §16 |
Not cached: anything with emails (privacy), the caller's own status/position (per user, computed per request),
idempotency records and outbox (they need DB transactions).
**Seats are never counted in Redis.** A Redis `DECR` seat counter would be faster, but then two stores must agree on
every sign-up, and a crash between them breaks the count. The DB row lock keeps seats and registration rows in one
atomic commit; the cache only shows them.

### 20.2 Keeping cache and DB consistent
The classic cache-aside race: reader A misses and reads version 5 from the DB; writer B commits version 6 and
deletes the key; A then writes version 5 into the cache → stale until TTL. Rules that close it:
1. **Every cached value carries the row `version`.** Refill uses a Lua script: write only if the key is empty or
   holds a lower version (`compare-and-set by version`). An older reader can never overwrite newer data.
2. **Invalidate = write a tombstone, not a plain delete:** after commit the writer sets `event:{id}` to
   `{tombstone: true, version: N}` (TTL 60 s). Readers treat a tombstone as a miss; the Lua guard refuses any refill
   with version < N, so the late reader A (version 5) is rejected.
3. **Invalidate after commit, never inside the transaction** (inside, a rollback would leave the cache cleared for
   nothing and, worse, a reader could refill the old row before the commit).
4. **Guaranteed invalidation through the outbox:** the same transaction that changes the row writes an outbox event;
   a `CacheInvalidator` consumer writes the tombstone. The request also writes it right after commit (fast path).
   If Redis is down at that moment, the outbox consumer retries until it succeeds → the cache cannot stay stale
   longer than the outbox lag (target p95 < 5 s), and TTL is the final bound.
5. **Lists** are keyed by version, so a version change makes all old pages unreachable; they expire by TTL.
6. **Stampede protection:** on a miss, one refiller per key takes `lock:{key}` (`SET NX PX 2000`); others wait up to
   100 ms for the value, then read the DB directly (never block on Redis). Plus in-process single-flight.
7. **Redis failure = slower, never wrong:** every Redis call has a 50 ms timeout and a circuit breaker; on error the
   read goes to the DB and the write skips the cache step (the outbox consumer repairs it later).
8. **Page snapshot:** when the page is built from the DB, the summary and the lists are read in **one**
   `REPEATABLE READ READ ONLY` transaction, so counters and lists always match each other.
9. Key prefix has a format version (`seats:v1:`), so a deploy that changes the cached shape just uses `v2`.

### 20.3 Cache tests
- Race test: hold reader A between its DB read and its refill (test hook), commit a write, release A → cache keeps the newer version.
- Tombstone: invalidation then old-version refill → refused.
- Redis stopped (container paused) → API answers from DB, no 5xx; after restart the outbox consumer heals the keys.
- Stampede: 500 parallel reads on a cold key → 1 DB read for the summary (count via query log).
- After every load test: compare each cached `event:{id}` with the DB row (version and counters equal or key absent).

## 21. Admin page (U 2026-12-19: "a simple admin page for the admin to manage")
### 21.1 Scope
Full admin CRUD per spec US11 / FR-029…FR-036; screens, filters and actions are listed in `contracts/api.md`
(§Admin) and the UI in §24. Roles `USER | ADMIN`; first admin from the seed; admins create other admins.
Admin pages are under `/admin` in the same web app (lazy-loaded chunk), protected by role in the UI and by
`AdminGuard` on every `/api/admin/*` route.

### 21.2 Admin write rules
| Action | Rule | Concurrency control |
|---|---|---|
| Edit event | client sends `If-Match: <version>`; changed meanwhile → 412 `VERSION_CONFLICT` (UI reloads and shows the new values) | optimistic `version` check **inside** the event row lock |
| Capacity up | extra seats promote the waitlist FIFO in the same transaction | event lock |
| Capacity down | below `confirmed_count` → 409 `CAPACITY_BELOW_CONFIRMED` (nobody loses a confirmed seat silently) | event lock |
| Start time | must stay in the future; a started event cannot be edited | event lock |
| Cancel event | soft delete: `status = CANCELLED`, `cancelled_at`; all active registrations → CANCELLED; sign-up/cancel then answer 409 `EVENT_CANCELLED`; outbox `EventCancelled` + one `RegistrationCancelled(reason=EVENT_CANCELLED)` per registration (§27.20) | event lock, then registrations locked in `id` order |
| Remove attendee | same domain method as a user cancel (promotion included), actor = admin, reason stored | event lock |
| Create user | email unique (`lower(email)`), temporary password, `must_change_password = true` | unique index; violation → 409 |
| Edit user | `If-Match` version; email change re-checks uniqueness; role change guarded by last-admin rule | user row lock + version |
| Delete user | soft delete: `status = DELETED`, name → "Deleted user", email → `deleted+<id>@invalid`, `token_version + 1`; every active registration cancelled through the same domain method as a user cancel (promotion included), one event at a time in id order | user lock, then each event lock (order §22.1 adjusted: see §22.4) |
| Reset password | sets a temporary password + `must_change_password`; `token_version + 1` | user row lock |
| Add attendee | same `SignUpForEvent` use case with the chosen user | event lock |
| Bulk actions | each item runs as its own transaction and its own audit row; the response lists ok / failed per id (no all-or-nothing across many events: it would hold many hot locks at once) | per item |
| CSV export | see §27.21 (formula escaping, 413 above the cap, bounded cursor) | REPEATABLE READ snapshot |
| Disable user | `status = DISABLED`, `token_version + 1` → all their tokens stop working at once; their spots stay (admin removes them separately if needed) | user row lock; cache `user:{id}:auth` tombstoned after commit + via outbox |
| Retry dead outbox | `dead_at = null`, `attempts = 0`, `available_at = now()` | row lock, only if still dead |
- All admin writes need an `Idempotency-Key`, write an `admin_audit` row and an outbox event **in the same transaction**.
- Admin cannot disable themself or the last admin (409 `LAST_ADMIN`).

### 21.3 Token revocation (closes R26)
JWT carries `tv` (token version). `JwtAuthGuard` checks `status = ACTIVE` and `tv = token_version` using the
cached `user:{id}:auth` (miss → DB). Disable → `token_version + 1` → the next request with an old token gets 401.
Write use cases re-read the user row (`FOR SHARE`) inside their transaction, so a request that passed the guard a
moment before the disable cannot commit a new sign-up afterwards.

## 22. Whole-system consistency review (concurrent users)
Isolation: **READ COMMITTED + explicit row locks** (standard for Postgres OLTP). Not SERIALIZABLE: under a hot event
it would abort most transactions with serialization failures; explicit locks give the same safety with no retries.

### 22.1 Lock order (prevents deadlocks)
Always: `event` → `registration` (by `id`) → `app_user` (`FOR SHARE`) → `idempotency_key` / `outbox_event` / `admin_audit`
(inserts). No transaction ever locks a user and then an event. A detected deadlock (`40P01`) or lock timeout is
retried once by the unit of work (safe: same Idempotency-Key, transaction rolled back), then 503 `BUSY_RETRY`.

### 22.2 Every concurrent pair
| # | A | B | What could go wrong | Control | Test |
|---|---|---|---|---|---|
| C1 | sign-up | sign-up (same event) | overbooking | event lock + `CHECK confirmed_count <= capacity` | T1, L1 |
| C2 | sign-up | cancel | freed seat lost / double promotion | event lock; promote in same tx | T2, L2 |
| C3 | sign-up | sign-up (same user, 2 keys) | two spots | lock + partial unique index | T5, L4 |
| C4 | sign-up | admin capacity down | capacity below confirmed | event lock; 409 rule | C-T1 |
| C5 | sign-up | admin cancel event | spot in a cancelled event | event lock; status check | C-T2 |
| C6 | user cancel | admin remove same attendee | double cancel / double promotion | event lock; second gets 404 `NOT_SIGNED_UP` | C-T3 |
| C7 | admin edit | admin edit | lost update | `If-Match` version under lock → 412 | C-T4 |
| C8 | admin capacity up | cancels | wrong number promoted | event lock; promote `capacity − confirmed` FIFO | C-T5 |
| C9 | register | register (same email) | two accounts | unique `lower(email)`; violation mapped to 409 `EMAIL_TAKEN` (no check-then-insert only) | T10 |
| C10 | disable user | user's sign-up in flight | disabled user gets a spot | `FOR SHARE` re-check inside the tx | C-T6 |
| C11 | relay | relay | double dispatch | SKIP LOCKED + lease; inbox for repeats | T8, T9 |
| C12 | consumer | consumer (same event) | two notifications / two invalidations | inbox unique `(consumer, event_id)` | T9 |
| C13 | idempotent request | same key in parallel | double effect | claim `ON CONFLICT`, lease | T4 |
| C14 | cache refill | invalidation | stale cache | version CAS + tombstone + outbox | §20.3 |
| C15 | migrate (replica 1) | migrate (replica 2) | double DDL | advisory lock | T041 |
| C16 | retention job | relay / claims | deleting live rows | delete only published > 7 d, keys expired > 24 h with no live lease | C-T7 |
| C17 | page read | any write | counters and lists disagree | one `REPEATABLE READ` snapshot | C-T8 |
| C18 | admin retry dead outbox | relay | dispatched twice | `WHERE dead_at IS NOT NULL` guard + inbox | C-T9 |
| C19 | last admin disables self | another admin disables them | no admin left | lock all admin rows (`FOR UPDATE`, by id) and count | C-T10 |
| C20 | cancel / promotion | user deletion | seat given to a deleted user; invariant broken | promotion cancels DELETED users' waitlisted rows in the same tx and takes the next; DISABLED users promoted normally (R§28.4) | C-T20 |

### 22.3 New tests
C-T1…C-T10 above (integration, real Postgres + Redis, run with forced interleaving through test hooks or parallel
promises); load scenario **L9**: L3 traffic plus an admin bot editing capacity, removing attendees and cancelling
2 events → invariant SQL + cache check pass.

### 22.4 Lock order with user deletion
User deletion touches one user and many events. Order: lock the user row (`FOR UPDATE`), set DELETED, commit; then
cancel each active registration in its **own** transaction (event → registration), driven by an outbox event
`UserDeleted` (so a crash midway resumes). Never hold a user lock and an event lock in the same transaction → the
§22.1 order stays acyclic. Until the follow-up finishes, the deleted user's spots are already blocked from new
actions (token revoked) and are released within seconds. _(Amended: §27.3, §27.18.)_

## 23. Review log, round 3 (2026-12-19)
| # | Finding | Fix |
|---|---|---|
| R28 | No cache for hot reads | Cache-aside in Redis (§20) |
| R29 | Plain delete-on-write still allows a late stale refill | Version CAS + tombstone (§20.2) |
| R30 | Invalidation lost if Redis fails after commit | Outbox-driven invalidation + TTL bound |
| R31 | Event page read counters and lists in separate statements | One read-only snapshot transaction |
| R32 | Disabled users kept working until JWT expiry | `token_version` + cached auth check |
| R33 | No lock-order rule → deadlock risk once admin writes exist | §22.1 order + one retry |
| R34 | Register relied on a pre-check for duplicate email | Unique violation mapped to 409 |
| R35 | Admin writes had no concurrency rule | `If-Match` + event lock (§21.2) |

## 24. Admin UI (simple look, complete operations)
- One layout: sidebar (Dashboard, Users, Events, Messages, Audit log), table pages, drawer forms.
- Every list: search box, filter bar, sortable columns, page size 20/50/100, cursor or offset pagination
  (offset for admin lists: totals and page numbers are expected there; lists are bounded by filters and indexed),
  total count, URL query holds all of it, CSV export of the current filter, row checkboxes for bulk actions.
- Every destructive action: confirm dialog that names the target ("Cancel event 'Intro to TypeScript' — 23 attendees
  will be notified"); bulk dialogs show the count.
- Optimistic concurrency: edit forms load `version`; save sends `If-Match`; 412 → banner "Changed by someone
  else" + reload values.
- Toasts after each action; empty / loading / error states; WCAG basics (FR-047).

## 25. Multi-language (U 2026-12-19 "support multi language")
- **Standard:** i18n with message catalogs + ICU MessageFormat; library `react-i18next` (+ `i18next-icu`), locales `en`
  (default, fallback) and `vi`. Catalog files `web/src/i18n/{en,vi}/*.json`, split by area (common, events, admin, errors).
- **Language choice:** order = user account `preferred_locale` (after login) → `localStorage` → browser language (`vi*`
  → vi) → en. Switching calls `PATCH /api/me/preferences` (logged in) and updates `localStorage`; no reload.
  `<html lang>` follows.
- **Errors:** the API returns `{ code, message, params }`; `message` is English for logs and API users; the web shows
  `t('errors.' + code, params)`, falling back to `message` if a key is missing.
- **Dates / numbers:** `Intl.DateTimeFormat` / `Intl.NumberFormat` with the chosen locale and the browser time zone.
- **Notifications:** stored as `message_key` + `params` (jsonb), rendered on the client → language can change later.
- **CSV:** headers in the requester's locale (`Accept-Language` from the web app); data values unchanged.
- **Check:** a unit test fails when `en` and `vi` key sets differ or an ICU message does not parse; e2e runs the main
  flow once in each language.
- API validation messages: DTO errors map to codes (`VALIDATION_FAILED` + `fields[{field, rule}]`), translated in the web.

## 26. Decision index (Phase 0 format)
| Decision | Rationale | Alternatives rejected |
|---|---|---|
| Modular monolith + worker | seat change and promotion need one DB transaction (§2) | microservices: sagas/distributed locks for no gain |
| Pessimistic row lock on the event, counters on the row | hot counter, short lock (§15) | optimistic version: retry storm; SERIALIZABLE: aborts |
| Idempotency-Key, response stored in the same tx | effect and answer commit together (§7) | client-side dedup only: unsafe on retries |
| Transactional outbox + inbox | no lost / phantom events (§7) | publish after commit: lost on crash |
| Redis cache-aside, version CAS + tombstones, outbox invalidation | fresh within seconds, never older than DB (§20) | write-through: two stores in one write; Redis seat counters: split brain |
| Redis rate limits, fail-open | shared across replicas (§16) | in-memory: wrong with 2 replicas |
| JWT + token_version | simple, revocable (§21.3) | sessions table: more state; plain JWT: no revocation |
| Soft delete + anonymisation | history and positions stay correct (§17, §21.2) | hard delete: breaks promotion history |
| react-i18next + ICU, error codes translated on the client | standard, plural/format support (§25) | server-rendered text: cannot switch language later |
| k6 for load | scriptable, thresholds fail CI (§18) | JMeter: heavier; artillery: fewer thresholds |

## 27. Doubt-review corrections, cycle 1 (2026-12-19)
Reviewer: independent read-only subagent, given only the artifacts + spec (`doubt-review`). Each item
supersedes the earlier text it names. Ladder steps: 2 = contradiction between lines, 3 = walked-through interleaving.

1. **Outbox ordering (finding 1, ladder 3).** Strict per-aggregate order serialised a hot event to ~1 row per poll.
   New rule: no per-aggregate ordering in the relay. Claim `ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED`. Consumers
   are order-insensitive: notifications carry `occurredAt` and are listed by it; cache tombstones are CAS by version
   (item 4); the user-deletion consumer re-reads state. Index `(aggregate_id, id)` is dropped.
2. **Inbox only for DB-only consumers (finding 2, ladder 3).** `notifications` keeps the inbox (insert inbox + notification
   rows in one tx). `cache-invalidator` has no inbox: its write is a version-CAS tombstone, idempotent by itself; the
   row is acked only after Redis answers OK; a Redis error → retry with backoff (never dead before 8 tries).
3. **User deletion (findings 3, 18; ladder 3).** Delete tx (user row lock only, no event lock — keeps the §22.1
   order): status DELETED, anonymise, `token_version+1`, outbox `UserDeleted`. Follow-up consumer `user-deletion` (no
   inbox) pages through the user's CONFIRMED/WAITLISTED rows **on events not yet started**; each row in its own tx
   (event lock → registration) through a system cancel (`cancelled_by=USER_DELETED`) that promotes like a normal cancel
   and skips the started check only because started events are excluded by the query. A row already CANCELLED is
   skipped, so redelivery is safe. Rows on started events stay (history) and show "Deleted user". Until it finishes,
   promotion handles DELETED users by rule C20 (§28.4, §29.3), so no seat goes to a deleted user. Spec FR-012 / US11b now
   say "within 5 s".
4. **Cache versions (finding 4, ladder 3).** Every outbox payload `meta` carries `aggregateVersion`. Every tombstone write
   (post-commit fast path and invalidator) is Lua CAS: write only if stored `v` ≤ new version. `user:{id}:auth` TTL 60 s
   (was 5 min) and is tombstoned by `UserUpdated/Disabled/Deleted` with the user `version`. Real staleness bound: ≤ 5 s
   normally; ≤ TTL (60 s) only when Redis is lost or flushed (recorded risk, §27.23).
5. **Event page and per-user data (finding 5, ladder 3).** `GET /events/:id` returns public data only (cacheable, ETag
   `"<version>-<open|started>"`, `Cache-Control: public, no-cache`). Per-user status moves to `GET /events/:id/me`
   (private, ETag `"<version>-<userId>"`, `Vary: Authorization`, reads one indexed registration row + one count).
   "Started" is part of the ETag, so a 304 never hides the start.
6. **List cache invalidation (finding 6, ladder 2).** Key `events:upcoming:g{gen}:{cursor}`; `seats:v1:events:gen` is
   `INCR`ed after commit by every event create/edit/cancel (not by seat changes — the list holds no seat data, §28.2), and again by the
   invalidator. TTL 30 s stays as the last bound.
7. **Attendee/waitlist pages (finding 7, ladder 3).** Built in one `REPEATABLE READ READ ONLY` tx that reads
   `event.version` first and the rows after; the cached value stores `v`; on read, a page whose `v` ≠ current summary `v`
   is treated as a miss.
8. **Idempotency lease ownership (finding 8, ladder 3).** Column `lease_token uuid`. Claim / take-over sets a new token.
   COMPLETED write, error store and step-5 delete all use `WHERE user_id=$1 AND key=$2 AND lease_token=$mine AND
   status='IN_PROGRESS'`; 0 rows → this request lost the lease: it returns the stored response if COMPLETED, else 409
   `IDEMPOTENCY_IN_PROGRESS`. Lease 30 s; long operations (bulk, export) heartbeat every 10 s.
9. **Bulk actions (finding 9, ladder 3).** Each item runs under a derived key `bulk:{key}:{id}` (same table) so a retry
   replays finished items; an item whose effect is already in place maps to `ok:true` (e.g. `EVENT_CANCELLED` on cancel,
   `NOT_SIGNED_UP` on remove when the row is CANCELLED by this actor). Heartbeat as item 8.
10. **Scoping client ids (finding 10, ladder 1).** Admin registration routes lock the path event, then load
    `registration WHERE id=:registrationId AND event_id=:id` (else 404 `NOT_FOUND`). `userId` / `organizerId` must be
    ACTIVE (`FOR SHARE` read), else 409 `USER_NOT_ACTIVE`. Tests in C-T list.
11. **Pool acquire timeout (finding 11, ladder 3).** Driver acquire timeout and `57014`/`55P03`/`40P01` all map to
    503 `BUSY_RETRY` + `Retry-After: 1`; the web retries with the same key up to 3 times with jitter.
12. **FIFO key (finding 12, ladder 3).** `registration.seq bigint` = `event.next_seq` taken and incremented under the event
    lock; waitlist order and positions use `seq`, never app-side timestamps.
13. **Rate limits behind proxies (finding 13, ladder 2/3).** nginx `limit_req_status 429; limit_conn_status 429;` limits
    from env per compose profile (`load` profile raises them). Nest `app.set('trust proxy', 1)` and nginx sets
    `X-Forwarded-For`; a test asserts two client IPs get separate buckets.
14. **Login lockout abuse (finding 14, ladder 3).** Failure counter keyed by `(ip, email)` 5/15 min plus a global per-email
    soft limit 50/15 min; the response is the same `INVALID_CREDENTIALS` timing-equal whether the email exists or not.
15. **401 handling (finding 15, ladder 2).** Web logs out only on `UNAUTHENTICATED`. `POST /me/password` wrong current
    password → 400 `INVALID_CURRENT_PASSWORD`. Login wrong password stays 401 `INVALID_CREDENTIALS` (no token yet).
16. **Error code map (finding 16, ladder 2).** Single table in `contracts/api.md` §Error codes (code, status, i18n key,
    client behaviour). A unit test compares the server `ErrorCode` enum with `en`/`vi` `errors.*` keys.
17. **Seed race (finding 17, ladder 2).** A one-shot compose service `migrate` runs migrations + seed under
    `pg_advisory_lock`; api and worker `depends_on: migrate: condition: service_completed_successfully`. Seed is
    idempotent (upsert by email; events by fixed ids).
18. Folded into item 3.
19. **Request hash (finding 19, ladder 2).** Hash = method + route template + path params + normalised query + body +
    `If-Match`.
20. **Event cancel payloads (finding 20, ladder 2).** Cancel event writes `EventCancelled` + one
    `RegistrationCancelled{reason, registrationId, userId}` per registration in the same tx (rows inserted by one
    `INSERT … SELECT`). Admin remove uses `reason=ADMIN`.
21. **CSV (finding 21, ladder 1/2).** Cells starting with `= + - @ \t \r` get a leading `'`; above 50,000 rows → 413
    `EXPORT_TOO_LARGE` (narrow the filter); server-side cursor fetch 1,000 rows, statement timeout 60 s.
22. **Audit append-only (finding 22, ladder 2).** Trigger `admin_audit_no_change` raises on UPDATE/DELETE (works with one
    DB role); test asserts it.
23. **Minor items.** Lock order inside `app_user` = by id ascending, always (C19 and add-attendee). Retention: inbox
    rows 7 d with their outbox row; notifications 90 d; promotions kept (history). `must_change_password` enforced by a
    guard: only `POST /me/password`, `GET /me`, `PATCH /me/preferences` allowed until changed. Self password change
    bumps `token_version`. Single-flight lock released by Lua compare of an owner token. Recorded risk: Redis
    `FLUSHALL` drops tombstones → readers in flight may refill an older version, bounded by TTL 60 s; trigger =
    infrastructure only. Pre-checks (event cancelled/started) read the cached summary first, re-checked under the lock.
24. **Kept as-is:** none of the 22 findings was dropped; finding 18 merged into 3.

## 28. Doubt-review corrections, cycle 2 (2026-12-19)
1. **Hot-event burst (blocker 1, ladder 3).** Two pools per api instance: `write` 20 conns, `read` 10 conns (reads,
   auth, health never wait behind sign-ups). Per-event in-process admission: a semaphore per event id allows at most 8
   waiters per instance into the write pool; others wait in memory (no DB connection held) up to 10 s, then 503
   `BUSY_RETRY`. `lock_timeout` 5 s, acquire timeout 10 s. L1 and SC-002 count **final** outcomes after the contract's
   retry rule (same key, `Retry-After` + jitter, max 3); k6 implements that rule. Expected (not run): 2,000 drain in
   ~7–14 s, all requests settle within 3 retries.
2. **Seats-left in the list (blocker 2, ladder 2).** The list cache holds only ids + title + start + capacity (changes
   bump the list generation). `seatsLeft` is filled per row from `event:{id}` summaries (one `MGET`, version-checked,
   misses read from DB in one query). So the list follows the same ≤ 5 s rule as the event page. Spec unchanged.
3. **Edit token vs seat counter (blocker 3, ladder 2/3).** New column `event.details_version` (+1 only on title, start,
   capacity, status). `If-Match` / 412 use `details_version`; `version` stays for ETag and cache CAS. Same split for
   users: `app_user.version` is edit-only (users have no counters). Plan §4 example corrected.
4. **Promotion and non-active users (blocker 4, ladder 3).** Rule **C20**: DISABLED users keep their spots and are
   promoted normally (disable = cannot log in, nothing else; §21.2 holds). When promotion meets a waitlisted row whose
   user is DELETED, it cancels that row in the same tx (`cancelled_by=USER_DELETED`, `waitlist_count-1`) and takes the
   next row. So `waitlist_count > 0 ⇒ confirmed_count = capacity` always holds and FIFO is kept among living users.
   Added to the C-table with test C-T20.
5. **Names in cached pages (5, ladder 3).** Attendee / waitlist page keys add `n{namesGen}`; `seats:v1:names:gen` is
   INCRed after commit by user rename and delete, and by the invalidator for `UserUpdated` / `UserDeleted`.
6. **Per-consumer delivery (6, ladder 3).** Table `outbox_delivery(outbox_id, consumer, attempts, available_at,
   last_error, delivered_at, dead_at)` PK `(outbox_id, consumer)`, rows created with the outbox row. The relay claims
   deliveries (`SKIP LOCKED`), so one consumer failing never blocks another. `cache-invalidator` never dead-letters
   (capped backoff 5 min; dead after 24 h per §29.5). `outbox_event.done_at` = all deliveries delivered or dead.
7. **`/events/:id/me` (7).** Reads `event.version` then the rows in one `REPEATABLE READ READ ONLY` tx.
8. **Auth cache (8).** `user:{id}:auth` = `{status, tokenVersion, role, mustChangePassword, v}`; tombstoned on password
   change and admin reset.
9. **CSV (9).** `LIMIT 50001` probe in the same snapshot before headers → 413 or stream. Exports use the `read` pool and a
   global cap of 1 export at a time per instance (others 429 `RATE_LIMITED`).
10. **Login (10).** The per-email soft limit only adds a 1 s delay per attempt; it never refuses. `ACCOUNT_DISABLED`
    only after a correct password. Recorded risk: Redis down → login counters off, nginx limits remain.
11. **nginx errors (11).** `error_page 429 502 503 504` → JSON `{code:"RATE_LIMITED"|"INTERNAL"|"BUSY_RETRY"}` with
    `Retry-After: 1`; the web falls back to a status map when `code` is missing.
12. **Audit and erasure (12).** Audit `before`/`after` store field names and non-personal values; name and email
    appear only as `"<redacted>"`; target is the user id. Idempotency rows of admin user routes store `response_body`
    without email. Hash = HMAC-SHA256 with a server secret (also closes minor 20).
13. **Notifications order (13).** Order, cursor and index all use `(user_id, occurred_at desc, id desc)`; ETag =
    `<newest occurred_at>-<newest id>-<unreadCount>` from `ORDER BY occurred_at desc, id desc LIMIT 1` (no `max(uuid)`, §29.4).
14. **If-Match missing (14).** 428 `PRECONDITION_REQUIRED` on admin PATCH without a valid `If-Match`.
15. **Mark read (15).** `UPDATE notification SET read_at=now() WHERE user_id=:caller AND id = ANY(:ids)`; test with
    another user's id → 0 rows, 204.
16. **Bulk key length (16).** Derived key = `bulk:` + sha256(key + ':' + id) (69 chars).
17. **Stampede (17).** Stale-while-revalidate: on a miss with an old envelope (tombstone keeps the last data + `v`),
    waiters serve the last data marked with its version for ≤ 2 s while one refill runs; no direct DB fall-through except
    when there is no old data.
18. **User-deletion vs start (18).** The system cancel re-checks `starts_at` under the event lock; started → skip row.
19. **Minor.** Redis `maxmemory-policy noeviction` (§29.11).
    `/health` public = `{status}`; details at `/admin/health`. Admin `outbox` and `audit` lists use cursor pagination
    without totals. Admin remove reason travels as `?reason=`. Relay lease = 60 s and released per delivery.
    Estimate 18–22 h everywhere.
Dropped: 0.

## 29. Doubt-review corrections, cycle 3 (2026-12-19) — wins over §27 and §28
1. **Claim release on every non-final exit (blocker 1, ladder 3).** Per-event admission runs **before** the idempotency
   claim, so waiting holds no claim. After the claim, every exit that is not COMPLETED and not a stored domain error
   (503 `BUSY_RETRY` from 55P03 / 57014 / 40P01 / acquire timeout, 500) deletes the claim with the `lease_token` guard.
   Client abort: the server request continues; a retry meets `IN_PROGRESS` → 409 → client waits 1 s and retries; the
   web retry budget for `IDEMPOTENCY_IN_PROGRESS` is 10 s total (longer than the 5 s lock timeout). Test: 503 then
   retry with the same key → 201.
2. **detailsVersion exposed (blocker 2, ladder 2).** `GET /admin/events/:id` returns `detailsVersion` and
   `ETag: "<detailsVersion>"`; the admin form sends it in `If-Match`. Test: a sign-up between GET and PATCH → 200.
3. **Promotion locks the candidate user (3, ladder 3).** Promotion takes `FOR SHARE` on the candidate's `app_user` row
   (order event → registration → user, as §22.1); the delete tx takes `FOR UPDATE` on that row, so they serialise:
   either the delete commits first (promotion sees DELETED → C20) or the promotion commits first (the user-deletion
   consumer then cancels the confirmed spot and promotes the next). FR-012 "never promoted" holds for the committed
   state seen after the delete. Test: interleaving with a test hook.
4. **Notification ETag (4).** No `max(uuid)`; see the edited line in §28.13.
5. **Delivery rows (5, ladder 2).** Subscriptions are static: `notifications` ← Registration*, EventCancelled;
   `cache-invalidator` ← all types; `user-deletion` ← UserDeleted. Delivery rows are inserted only for subscribed
   consumers. The relay claims from `outbox_delivery` only; `outbox_event` keeps `id, aggregate_type, aggregate_id,
   type, payload, occurred_at, done_at`. `done_at` set when every delivery is delivered **or dead**; the
   cache-invalidator delivery is replaced by a TTL bound after 24 h of failure (marked dead, logged) so rows are not
   pinned. Retention: events `done_at` > 7 d with their deliveries. A consumer added later only receives new events
   (documented). Event cancel: the per-registration `RegistrationCancelled` rows + deliveries are written by one
   `INSERT … SELECT` each (2 statements, ~2,000 rows ≈ 30–60 ms, expected, measured in L-tests); cancel is rare and admin-only.
   B1 recomputed: a sign-up writes registration + event update + 1 outbox + 2 deliveries + idempotency update ≈
   6 statements, expected 4–8 ms → 125–250 sign-ups/s; a 2,000 burst drains in ~8–16 s (expected, not run).
6. **SWR scope (6).** SWR only for `event:{id}` summaries and list/attendee pages. `user:{id}:auth` never serves stale:
   tombstone = miss → DB read with single-flight.
7. **Replay body (7).** Admin user routes return the user **without email** in the first response too (the admin UI
   refetches `GET /admin/users/:id`), so the replay equals the original.
8. **List miss path (8).** Summary misses during a list build use the same single-flight + SWR as the event page and
   refill the summaries version-checked.
9. **Gateway errors (9).** nginx 502 / 504 → JSON `{code:"UNKNOWN_OUTCOME"}`; the web retries mutations with the same
   key (safe by idempotency), max 3, then toast "check your registration". Export cap 429 carries `Retry-After: 30`.
10. **Bounded deleted-row loop (10).** Promotion cancels at most 50 DELETED waitlisted rows per tx; if the cap is hit it
    stops with the seat free and `waitlist_count > 0`, enqueues `PromotionPending(eventId)` in the outbox, and a worker
    continues in the next tx. Invariant becomes: `waitlist_count > 0 ⇒ confirmed_count = capacity` **or** a pending
    `PromotionPending` exists for the event (the invariant SQL checks both).
11. **Redis eviction (11).** `maxmemory-policy noeviction` with a 256 MB budget; on OOM the cache write fails and the
    code falls back to the DB (fail-open for cache) and to fail-open for rate limits (recorded risk: memory full →
    rate limits off). Memory alarm at 80% in `/admin/health`.
12. **Stale lines (12).** Edited in place: claim hash, lock timeouts, pool numbers + `max_connections`, relay claim,
    dead-delivery text, B6 index, §27.3 promotion line, §27.6 seat-change bump, §28.13 ETag. `plan.md` updated too.
Dropped: 0. Cycle 3 is the last allowed cycle (doubt-review): stop and report.

## 30. Analysis fixes (speckit-analyze, 2026-12-19)
- Per-event admission is a NestJS guard/interceptor ordered **before** `IdempotencyInterceptor` (global order:
  rate limit → auth → admission → idempotency → handler), so a request waiting in the queue holds no claim (§29.1).
- Load scenario L9 added (§18) for SC-003. L5 threshold: event page p95 < 300 ms (SC-004).
- Seed has an admin account and is idempotent (§11); startup order rewritten (§12b).
