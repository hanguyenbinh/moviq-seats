# Implementation Plan: Seats — event sign-up with waitlist

**Branch**: `001-seats-app` | **Date**: 2026-12-19 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-seats-app/spec.md`

The design is in [research.md](research.md) (one consolidated version, cited as R§n), with
[data-model.md](data-model.md), [contracts/api.md](contracts/api.md), [quickstart.md](quickstart.md) and
[tasks.md](tasks.md). Earlier review rounds are archived in [research-history.md](research-history.md).

## 1. Goal

Build the Moviq take-home "Seats" app (S: assessment PDF, 2026-12-19): create events, event page, sign-up with
waitlist, cancel with automatic promotion. The user widened the scope on 2026-12-19 (U):
- "implement authentication … simple" → JWT; "clean code, clean architecture";
- "idempotency case and outbox pattern … implemented carefully";
- "unit test, end-to-end test, integration test … cover over 95%";
- "1,000 users, 2,000 users … write the stress test"; "rate limiter"; "database versioning"; deletion;
- "use Redis … data read often … ensure data consistency"; "multi users update, delete";
- "a simple admin page … full create, edit, delete … filter and pagination … suggest what is missing";
- "support multi language"; "basic features → the standard choice".
- "Review the plan again … review every detail" (this revision).
Scope: one repo `moviq-seats` (api + worker + web + load tests), run by `docker compose up`.

## 2. Cause

N/A — new project; no existing code. The design drivers are:
- the core invariant: confirmed ≤ capacity, FIFO, and each freed seat promotes exactly one person, under concurrency (S, U);
- 2,000 users at once on one event (U) → the hot event row is the bottleneck (R§4, R§18 L1);
- many writers on the same rows (users, admins, workers) → one lock order, versions and actor re-checks (R§4, R§19).

## 3. Flow

```mermaid
flowchart TD
  A[POST /events/:id/registrations + Idempotency-Key] --> N[nginx: IP limit, X-Forwarded-For overwritten]
  N --> B{IP limit ok?}
  B -- no --> B1[429 RATE_LIMITED]
  B -- yes --> C{JWT valid, tv and status from auth cache?}
  C -- no --> C1[401 UNAUTHENTICATED]
  C -- yes --> D{user limit ok? DTO valid?}
  D -- no --> D1[429 / 400 VALIDATION_FAILED, no key row]
  D -- yes --> R{key COMPLETED?}
  R -- same hash --> R1[replay stored response]
  R -- other hash --> R2[422 IDEMPOTENCY_KEY_MISMATCH]
  R -- no --> E{per-event admission within 10 s?}
  E -- no --> E1[503 BUSY_RETRY, no claim]
  E -- yes --> F{claim key}
  F -- live lease elsewhere --> F1[409 IDEMPOTENCY_IN_PROGRESS]
  F -- claimed --> G[tx: lock event, re-check actor]
  G -- lock/statement timeout, deadlock x2 --> G1[503 BUSY_RETRY, claim deleted]
  G --> H{started / cancelled?}
  H -- yes --> H1[409 EVENT_STARTED / EVENT_CANCELLED, stored on key]
  H -- no --> I{active spot?}
  I -- yes --> I1[200 alreadySignedUp]
  I -- no --> J{confirmed < capacity AND waitlist empty?}
  J -- yes --> J1[CONFIRMED]
  J -- no --> J2[WAITLISTED]
  J1 --> K[seq, counters, version+1, outbox + deliveries, key COMPLETED by lease token]
  J2 --> K
  K -- token lost: 0 rows --> K1[rollback, return stored answer or 409]
  K --> L[commit → after commit: raise_floor event:id, INCR events:gen]
  L --> M[worker: per-consumer relay, SKIP LOCKED]
  M --> M1[notifications via inbox]
  M --> M2[cache-invalidator: raise_floor with aggregateVersion]
```
Cancel, admin capacity change, admin remove and user deletion follow the same shape with "free a seat" and
promote(n) (R§6, R§7).

## 4. Example

Event "Intro to TypeScript", capacity 2, version 4: alice CONFIRMED (seq 1), bob CONFIRMED (seq 2), carol WAITLISTED (seq 3).
- `DELETE /api/events/E1/registrations/me` (alice, `Idempotency-Key: k-77`) → `200 {"cancelled":true,
  "promotedName":"Carol","version":5}`.
- Rows after: alice CANCELLED (`cancelled_by=SELF`), carol CONFIRMED; `confirmed_count=2, waitlist_count=0,
  version=5, details_version=1`; `promotion(carol, freed_by=alice, reason=CANCEL)`; outbox `RegistrationCancelled`
  (cache-invalidator only) and `RegistrationPromoted` (notifications + cache-invalidator, `pending_deliveries=2`).
- `idempotency_key.response_body` = `{"cancelled":true,"promotedUserId":"<carol id>","version":5}` (no name).
- Same request again with `k-77` → same 200 body (name resolved again) + `Idempotent-Replayed: true`; no row changes.
- Admins A and B open the edit form (`details_version=1`); A saves capacity 3 → `details_version=2`; B saves with
  `If-Match: "1"` → `412 VERSION_CONFLICT`. Seat changes and user language changes never cause a 412.
- Carol's bell (vi): "Bạn đã được xác nhận chỗ cho Intro to TypeScript".

## 5. Result

**Tests first** (file + assert) — full list in tasks.md, matrix CT-1…CT-30 in R§19:
- Happy: `api/src/events/domain/event.sign-up.spec.ts` — confirm iff free seat and empty waitlist;
  `api/test/int/cancel.int-spec.ts` — cancel promotes the lowest `seq`, counters match.
- Negative: sign-up after start → 409 `EVENT_STARTED`; cancel without spot → 404 `NOT_SIGNED_UP`; every `/admin/*`
  route → 401 / 403 (`admin-access.int-spec.ts`); same key, other body → 422; admin enable of a DELETED user → 409
  `USER_DELETED`.
- Validation: capacity 0 / 1.5 / 100,001, past start, start without offset, empty title, email > 254, password 7 or 73
  bytes, malformed JSON, bad uuid / cursor / sort → 400 with `fields`.
- Edge / concurrency: CT-1…CT-30 incl. lease loss → rollback (CT-20), concurrent acks (CT-17), Redis outage → epoch
  (CT-22), capped promotion + sign-up in the gap (CT-25); e2e nginx header overwrite; i18n key parity.
- Load (k6): L1–L9 with invariant SQL and cache check after each.
- Coverage gate ≥ 95% (api unit + int merged; web).

**Code steps**: tasks.md T001–T148 — setup → foundation (UoW, CommandRunner, outbox, cache, limits, scheduler, web
shell) → US1 → US2 → US3 → US4 → US5 → seed → US11 admin → US7 ∥ US6 → US8 → US10 → US9 → US12 → e2e → load → polish.

**Will not touch**: real email/SMS, payments, public deployment, organizer edit/delete, microservices.

**Run**: not run (design only; nothing is implemented yet).

## 6. Risks

| Risk | Likelihood | Effect | Handling |
|------|------------|--------|----------|
| Scope far above the brief's 3 h (*expected* 30–40 h for 148 tasks; not measured) | certain | reviewer may judge time use | README states real time and core vs added scope |
| Hot event lock waits exhaust the pool | under L1 load | API stalls | counters on the row, FIFO admission 8 per instance, two pools, timeouts, claim released on 503, same-key retry (R§3–R§5) |
| Redis down or memory full | infrastructure only | rate limits and login counters off; reads from DB | nginx limits remain; breaker; epoch on recovery; alarm at 80% (R§9, R§17) |
| Promotion capped (> 50 in one tx) | admin bulk actions only | ≤ 10 s with a free seat and a waitlist; no one jumps the line | sign-up rule + sweeper (R§6, CT-25) |
| user-deletion consumer failing | infrastructure only | deleted user's seats held until it recovers (dead after 24 h) | dashboard + admin retry (R§7) |
| Password-change response lost | network after commit | user logs in with the new password | documented (R§5) |
| Token in `localStorage` | XSS only | token theft | CSP, no inline scripts, logout-all (R§10, R§11) |
| 95% branch coverage on the web app | likely hard | time | Testing Library; exclusions listed with reasons |
| k6 numbers on a laptop | certain | indicative only | `docs/LOAD_TEST.md`; correctness checks are machine-independent |

### Review record
Cycles 1–3 of `doubt-review` (59 findings, all applied, 0 dropped) and the `speckit-analyze` pass (19 findings, all
fixed) are archived in `research-history.md`.

**Cycle 4 — detailed review (2026-12-19).** Three read-only reviewers in parallel (concurrency / outbox / cache /
idempotency; API / security / admin / i18n; tasks / tests / infrastructure / load), given the artifacts and the spec
only. Every finding was checked against the cited lines before acting. Ladder: 2 = contradiction, 3 = walked-through
interleaving.

| Area | Findings (count) | Ladder | Class | Action |
|---|---|---|---|---|
| Documents disagree (supersede chain, stale R§13/R§17 lines, position defined 3 ways, retry budget 3 vs 10 s, guard order, `published` vs `done_at`, invariant false-fails) | 9 | 2 | valid | research.md rewritten as one version, nothing superseded; history archived |
| Waitlist jump during a capped promotion; `PromotionPending` had no subscription | 1 | 3 | valid | sign-up rule `waitlist_count = 0`, sweeper job, CT-25 (R§6, R§7) |
| `done_at` lost update on concurrent acks; admin retry left `done_at` set; retry route could not name the delivery | 3 | 2–3 | valid | `pending_deliveries` counter, retry resets it, route `(outboxId, consumer)` (R§7, CT-17/18) |
| Lease loss could still commit an effect; lease shorter than worst case | 1 | 3 | valid | COMPLETED update in the effect tx, 0 rows → rollback, lease 60 s (R§5, CT-20) |
| Cache envelope: tombstone vs refill rule unclear, SWR ETag wrong, no read-your-writes | 3 | 2–3 | valid | `{e, floor, v, data}`, own-version ETag, `minVersion` (R§9, CT-21) |
| Stale cache after a Redis outage; OOM blocks tombstones; unbounded versioned keys | 3 | 3 | valid | epoch, `DEL` fallback, 10 s TTL on versioned pages (R§9, CT-22) |
| Auth cache not repaired by the outbox on reset / role change | 1 | 2 | valid | `UserUpdated` covers every auth field (R§7) |
| Last-admin count undefined; actor not re-checked in the tx; promotion locks users out of id order | 3 | 3 | valid | ACTIVE-admin count, actor re-check, select then lock by id (R§4, R§13, CT-13/14/15) |
| Capacity increase unbounded under the lock | 1 | 3 | valid | promote ≤ 50 per tx, sweeper, capacity ≤ 100,000, statement timeout (R§6) |
| `app_user.version` bumped by language change → false 412 | 1 | 3 | valid | `app_user.details_version` (data-model) |
| Bulk: no outer claim, action not in item hash | 2 | 3 | valid | outer claim over (action, ids), item hash (action, id) (R§5) |
| Replay before admission; FIFO semaphore; claim/delete race | 3 | 3 | valid | R§3 step 8, R§5 claim loop |
| Dead-letter too early for user-deletion; one relay loop for all consumers | 2 | 3 | valid | 24 h rule, per-consumer loops (R§7) |
| Missing indexes for admin search and retention | 1 | 2 | valid | trigram on user name/email, delivery and retention indexes (data-model) |
| Admin contract gaps: DELETED target, started event on remove/cancel, add-attendee 409 vs 200, `reason` without storage, LAST_ADMIN order, unpaged manage view | 6 | 2 | valid | contract rewritten; `reason` dropped; `USER_DELETED`; paging (contracts/api.md) |
| Framework errors unmapped; no input bounds; `requestId` missing; If-Match forms; check order | 5 | 2–3 | valid | R§12, error filter cases (T014) |
| Security: published api port defeats XFF; nginx could rewrite API errors; no CSP; PII in logs and Redis keys; no logout-all; no password-change throttle | 6 | 3 | valid | only nginx published, header overwrite, intercept off, headers, redaction, hashed keys, logout-all, `pwfail` (R§10, R§11) |
| Language: account default overrides device; `mustChangePassword` not in `/me`; NOT_FOUND behaviour; organizer field; replay holds names | 5 | 2–3 | valid | nullable locale, `/me` field, split behaviour, `organizerName` + names gen, ids-only bodies |
| Spec acceptance without a test (admin route walker, returnTo, cancelled page, 429 toast, not-found, negative notifications, params, rule keys, client codes) | 9 | 2 | valid | tests added (T023, T062, T090, T105, T139, T022) |
| Tasks order: tests needing admin or later routes in early phases; seed via later use cases | 4 | 2 | valid | phases reordered; probe module and factories; seed phase after US5 |
| Infrastructure tasks missing (Dockerfiles, healthchecks, compose overrides, nginx re-resolve, app shell) | 2 | 2 | valid | T006–T008, T040 |
| Pipeline not buildable in NestJS order (throttle before auth, pipes after interceptors) | 2 | 2 | valid | guards + `CommandRunner` after validation (R§3) |
| Test infrastructure (reset, profiles, timeouts, Redis pause, test DB, run in band), coverage merge, use-case unit specs | 4 | 2 | valid | T010, T011, Jest projects, fakes |
| RED steps that would pass; GREEN not re-running earlier specs; gate before review | 3 | 2 | valid | RED names failing cases; GREEN = full suite (reason stated); review T147 before gate T148 |
| Seed dates, started event, registrations; quickstart commands; e2e state between languages; 502 not reproducible; fixture loading | 5 | 2–3 | valid | R§16, quickstart rewritten, reset projects, fault hook, `docker compose exec` fixture |
| Load: setup, ordering, profiles, p95 vs drain, L6 source IPs, Redis-vs-DB check | 4 | 2 | valid | R§18 rewritten; `check-cache.ts`; 5 k6 containers |
| Other tests (FR-006, FR-019, `/health` 503, events CSV, 428, memory alarm, JWT secret check, graceful shutdown, threadpool) | 9 | 2 | valid | placed in T014, T037, T044, T054, T092, T093, T112 |
| Naming drift (`common` vs `shared`, test ids, migration name), ESLint flat config, bash smoke script, estimate | 5 | 1–2 | valid | fixed; `smoke.mjs`; estimate marked *expected* |
| No idempotency key on register / password change | 1 | 3 | trade-off kept | natural behaviour + recorded risk (R§5, R§17) |
| Soft-limit and fail-open rate limiting when Redis is down | 1 | 3 | trade-off kept | infrastructure-only trigger, nginx limits remain (R§17) |

Totals: 87 findings from 3 reviewers (35 tasks / tests / infrastructure, 30 API / security, 22 consistency); findings with several parts were split into 105 items, grouped
into the 30 rows above. Applied 103 items, kept 2 as trade-offs, dropped 0. No blocker remains that the reviewers could prove
from the text.

**Cycle 5 — confirming review of the rewritten files (2026-12-19).** Same three areas, fresh reviewers, the Cycle 4
table given as known findings (report only a wrong or incomplete fix). Each finding was checked against the cited line.

| Area | Findings (count) | Ladder | Class | Action |
|---|---|---|---|---|
| Late or double ack after a relay lease expires mid-dispatch → `pending_deliveries` decremented twice | 1 | 3 | valid (blocker) | guarded ack / fail / dead, lease renewed per dispatch, batch 20 for `user-deletion` (R§7, CT-26) |
| Claim deleted after commit (failure while building the response) → effect runs twice | 1 | 3 | valid (blocker) | release only `IN_PROGRESS`; answer built inside the tx; committed key never deleted (R§5, CT-28) |
| Admin add-attendee does not lock the target → DELETED user left CONFIRMED | 1 | 3 | valid (blocker) | one user lock batch incl. targets, re-check (R§4, R§6, CT-27) |
| Actor `FOR SHARE` then admin rows `FOR UPDATE` → lock upgrade deadlock; actor vs candidates out of id order | 1 | 3 | valid | one ordered user lock batch per tx; CT-14/15 assert no `40P01` (R§4) |
| Retention deletes dead deliveries; retry vs retention lock order | 1 | 3 | valid | retention skips events with a dead delivery; one lock order (R§7) |
| Session advisory lock through a pool | 1 | 3 | valid | dedicated scheduler connection (R§7, R§4 budget) |
| `raise_floor` on an absent key; refill ignores the epoch it started under | 1 | 3 | valid | floor-only envelope; epoch captured before the DB read (R§9) |
| Export cut by `idle_in_transaction_session_timeout` | 1 | 3 | valid | timeout off for the export tx; `#END` row (R§13) |
| One failed `raise_floor` + `DEL` with Redis up → stale up to 60 s | 1 | 3 | valid + risk | dirty flag → epoch INCR on the next call; residual risk recorded (R§9, R§17) |
| `first_failed_at` not reset; invariant false-fails on started events; export "heartbeat" without a claim; 401 stored as a domain error; `bulk:` key collision | 5 | 1–2 | valid | R§5, R§7, R§18 |
| `must_change_password` never cleared | 1 | 3 | valid (blocker) | cleared by `POST /me/password` in the same tx; auth field; test in T044 (R§10) |
| nginx HTML 413; UNKNOWN_OUTCOME retried on routes without a key; cancelled-event check order; dashboard fields; email in list vs "never"; English "Deleted user" literal; CSV language; bad path id on page load; polling while gated; weak `returnTo` rule | 10 | 2–3 | valid | R§6, R§11–R§15, contracts/api.md |
| Quickstart without `.env`; 60 s revocation text; bulk transient item codes; reset-password self / no-op rows; self-cancel leaks a user id | 5 | 2–3 | valid | quickstart, R§5, R§13, contracts |
| Payload PII, client request id, route order, `ids: []`, page shapes, token on public routes, plain logout, seed in production, `Intl` format, one Docker IP | 10 | 1–2 | valid (3 as recorded risks) | R§3, R§7, R§8, R§10–R§17, contracts |
| RED cannot fail on imports; `&&` chains stop at the first red; domain files and actor check misplaced; bulk runner and CSV headers used before created | 4 | 2–3 | valid (blockers) | stub rule in the header; one command per RED run; T072 / T080 / T068 / T096 / T100 / T133 |
| `/api` prefix vs health path; `maxWorkers` per project; e2e fault not armable per test | 3 | 1–3 | valid (blockers) | global prefix; `--runInBand` in scripts; `POST /api/test/faults` (T002, T011, T030) |
| Redis not reset between runs; L6 profile; SQL mount; port clash; walker on an empty router; FR-002 expiry; coverage exclusions; i18n parity; in-process workers; secrets source | 10 | 1–3 | valid | T004, T007, T009, T010, T044, T090, T141, T143, T146, header rule |
| [P] on T009; JWT boot test; e2e language chain; L8 sampling; task count text and scenario SQL files | 5 | 1–2 | valid | T009, T044, T004, T141, R§17–R§18 |
| Page-level retry interplay (T120 vs earlier page specs); CT cases duplicated between T016/T017 and T122 | 2 | 1 | 1 valid, 1 noise | page case added to T118; duplicates kept on purpose (T122 is the one place that lists every CT row) |

Totals: 64 findings (14 concurrency, 26 API / security, 24 tasks / tests), 11 marked blockers, all confirmed.
Applied 63, noise 1, dropped 0. The blockers were all in edges added by the Cycle 4 rewrite; the core seat rules,
the event lock and the idempotency lease held in both rounds.

**Cycle 6 — review of the Cycle 5 edits only (2026-12-19).** Two fresh reviewers (backend rules; tasks, tests and
setup), the Cycle 5 table as known findings. Each finding was checked against the cited line (the admin route count
was counted in `contracts/api.md`: 28 rows, 29 routes).

| Area | Findings (count) | Ladder | Class | Action |
|---|---|---|---|---|
| A stale token sent to `/auth/login` → 401 → logout loop | 1 | 3 | valid | `/auth/*` ignores `Authorization` (R§3, T015) |
| Session advisory locks are re-entrant: one worker could overlap its own job; a dropped connection frees locks silently | 1 | 3 | valid | running flag per job, abort on connection loss (R§7, T021) |
| Export tx unbounded after the idle timeout was turned off; `EXPORT` audit row placement | 1 | 2 | valid | 120 s deadline, abort on socket close, audit row before streaming (R§13, T091) |
| Bulk "already in state → ok" contradicts the event check order | 1 | 2 | valid | item result = single-route answer (R§5, CT-30, T092) |
| Stale auth cache rejects the new token after a password change | 1 | 3 | valid | `tv` above cached → DB re-read (R§3, T019, T044) |
| Long `user-deletion` dispatch outlives its lease; stale relay can fail or kill a live delivery | 1 | 3 | valid | `lease_token` guard on ack / fail / dead, 50 rows per dispatch (R§7, data-model, T017) |
| Retry lock-order sentence wrong; registration write order unstated; plan example leaks `promotedUserId`; lost COMMIT ack and failed error store | 4 | 2–3 | valid | R§4, R§5, R§7, §4 example, CT-29 |
| Quickstart `cd` chain breaks; route count 30 vs 29; `--selectProjects` swallows the paths; stubs let RED pass | 4 | 2–3 | valid (blockers) | subshells; exactly 29; paths first; `NotImplementedError` + specific codes + `(guard)` marks |
| Phase 2 int RED in bootstrap; test profile, relay, scheduler, auth fixed in `createTestApp`; deadlock counter flushed late | 5 | 2–3 | valid | accepted bootstrap RED stated; `createTestApp` options, instance-scoped hooks, `fastForward`; deadlock assert moved to the app retry counter (T122) |
| e2e state shared between specs; Compose project names collide; `.env` overrides the load default; web image needs `api/`; load orchestration; smoke not fresh | 6 | 2–3 | valid | `resetStack()` per spec, throwaway email; `name:` per stack; `LOAD_PROFILE`; repo-root build context; `scripts/load-run.mjs`; `down -v` |
| Shared stubs owned twice; leftover `&&` chains; "module missing" wording; `/register` missing in `returnTo`; `same-in-both.json` owner; `envsubst` cannot pick a profile; 25 s pause; CT-27 hook; `/api` paths; migrations `afterAll`; unused e2e port | 11 | 1–2 | valid | T010 owns shared stubs, `;` between commands, T119 / T127, T023, T022 / T133, entrypoint script, 7 s vs 5 s idle timeout, `afterTargetRead`, header note, T013, T007 |


Totals: 36 findings (10 backend, 26 tasks / tests / setup), 4 marked blockers, all confirmed. Applied 36, dropped 0.
The file line endings changed by the Cycle 5 script were restored to LF.

**Cycle 6 self re-check (2026-12-19).** My own pass over the Cycle 6 edits with the rules of
`verify-own-doc-edits` (search each changed name in every file, count, check the diff). It found 12 gaps that Cycle 6
left, all fixed:
- New rules had no task that builds them: `NotImplementedError` (T010), the 40P01 retry counter (T025), the
  delivery `lease_token` and 30 s dispatch limit (T032), the scheduler running flag (T038), auth-cache re-read and the
  `/auth/*` rule (T048, T039, T022), the 50-row `user-deletion` dispatch (T098), the export deadline and audit order
  (T100), bulk item results (T096).
- The CT range said CT-1…CT-25 in 4 places (now CT-1…CT-30).
- CT-29 had no test (now in T016).
- `--reset` refused `NODE_ENV=load` (T027).
- Compose commands lacked the `-f` files of their project (T004, T138, R§18).
- T097 still used the old admin lock rule.
- The web build context was missing in T007.
- One typo.

Line endings checked: LF in every file. Diff: 125 changed lines. Task count: 148.

## 7. Benefits

- Reviewer: a small app whose core rule is proven under 2,000 concurrent users, with tests and load data.
- Users: fast pages, honest FIFO positions, notifications in their language, safe double clicks.
- Admin: complete management with search, filters, bulk actions, export and an audit trail.
- System: one atomic commit per change, reliable events, a cache that cannot serve data older than the DB allows.

## 8. Decisions needed

1. Approve `tasks.md` so `speckit-implement` can start (user rule).
2. Package installs at the start of implementation (T002–T005, T137): ok to install?
3. Optional: a third confirming pass on the Cycle 5 edits (smaller scope: only the lines changed in Cycle 5).

## 9. Implementation context (read by /speckit-tasks and /speckit-implement)

### Technical Context

**Language/Version**: TypeScript 5.x (strict), Node 22 LTS

**Primary Dependencies**: API — NestJS 11, MikroORM 6 (PostgreSQL driver + migrations), class-validator,
class-transformer, @nestjs/jwt, bcrypt, @nestjs/throttler + Redis storage, ioredis, pino / nestjs-pino, uuid (v7).
Web — React 18, Vite, React Router, TanStack Query, react-i18next + i18next-icu. Tooling — dependency-cruiser, ESLint
(flat config), Prettier. Tests — Jest + ts-jest + supertest, Vitest + Testing Library, Playwright,
@axe-core/playwright, k6 (`grafana/k6` image).

**Storage**: PostgreSQL 16 (source of truth, `pg_trgm`); Redis 7 (cache, rate limits, auth cache, login counters)

**Testing**: Jest projects `unit` + `int` (real Postgres / Redis from `docker-compose.test.yml`), Vitest, Playwright,
k6; coverage gate 95%

**Target Platform**: Linux containers via Docker Compose; modern browsers

**Project Type**: web application (api + worker + web)

**Constraints**: modular monolith; layers enforced by a test; every write idempotent and outbox-backed; DB is the only
source of truth; no external call inside a DB transaction

### Constitution Check

No `.specify/memory/constitution.md` in this repo. Gates used instead (the author's working rules):
- Standard design first, cited — PASS (R§1 table).
- No external call inside a DB transaction — PASS (relay outside; cache writes after commit).
- Tests first, red before green — PASS (every phase; RED names failing cases).
- English-only artifacts — PASS (user rule 2026-12-16; overrides the skill's `.vi.md` rule).
Re-check after design: PASS.

### Project Structure

```text
specs/001-seats-app/
├── spec.md
├── plan.md
├── research.md
├── research-history.md
├── data-model.md
├── quickstart.md
├── contracts/api.md
├── checklists/requirements.md
└── tasks.md
```

**Source files touched** (all new):

```text
docker-compose.yml, docker-compose.{test,e2e,load}.yml, .env.example, README.md
api/Dockerfile, api/src/{main,worker,migrate,seed,healthcheck,app.setup}.ts
api/src/{shared,identity,events,notifications,admin}/{domain,application,infrastructure,web}/…
api/src/worker/, api/src/load/, api/test/{arch,int,support}/…
web/Dockerfile, web/nginx.conf.template, web/errors/*.json
web/src/{app,pages,components,auth,account,events,notifications,admin,i18n,api,contracts-ts}/…
e2e/{tests,support,fixtures}/…
load/{lib/*.js,*.js}
scripts/smoke.mjs, docs/{PART1_ANSWERS.md,LOAD_TEST.md,COVERAGE.md,SEATS_LOGIC.vi.md}
```

### Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Worker process + outbox + Redis for a small app | user requirements (U 2026-12-19) | a single process with direct calls cannot meet "outbox implemented carefully" or the cache consistency rule |

## 7. Decision 2026-12-19 (during implement): no raw SQL
User: no raw SQL anywhere. Answers: schema = migration generated from the entities, raw SQL only in migration files;
advisory locks → `job_lease` rows through the ORM. The review rows above about session advisory locks are superseded.
Rules: research.md §20. Changed tasks: T010, T013, T021, T025, T026, T027, T038; data-model.md `job_lease`.
