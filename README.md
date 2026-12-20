# Seats

Event sign-up app with a fair waitlist (Moviq Fullstack Engineer Assessment, Part 2). Organizers create events with a
limited capacity; attendees sign up; when an event is full they join a waitlist and see their position; when a
confirmed attendee cancels, the first person on the waitlist is promoted automatically, in the same database
transaction.

The scope is far wider than the brief's "3 hours" (accounts, admin console, Redis cache, outbox, two languages, load
tests). See [Core vs added scope](#6-core-vs-added-scope) and [Time spent](#7-time-spent-and-why-the-scope-is-larger-than-3-hours).

**Start here:** [docs/RUNBOOK.md](docs/RUNBOOK.md) (clone, run with one command `node scripts/start.mjs`, try, test,
troubleshoot) and [docs/SYSTEM.md](docs/SYSTEM.md) (the system and its features).

Design documents: `specs/001-seats-app/` (`spec.md`, `research.md`, `data-model.md`, `contracts/api.md`, `plan.md`,
`tasks.md`). Rules are cited as R§n = `research.md` section n. A Vietnamese description of the business logic:
`docs/SEATS_LOGIC.vi.md`.

## 1. Run it

Prerequisites: Docker Desktop (Compose v2) and port 8080 free. Node 22 is needed only to run the tests or the smoke
script from the host.

One command (from the repository root; checks Docker, starts everything, waits until it is ready, prints the
accounts; full guide in [docs/RUNBOOK.md](docs/RUNBOOK.md)):

```
node scripts/start.mjs
```

Without Node.js: `docker compose up --build`.

Manual steps (the same result, step by step):

1. `cp .env.example .env` (optional: `docker-compose.yml` always reads `.env.example` and reads `.env` on top of it
   when it exists; the values in `.env.example` are placeholders for this local demo only).
2. `docker compose up --build`. Expected order: `db` and `redis` healthy, then the one-shot `migrate` service
   (migrations, then the seed) exits 0, then `api` x2 and `worker` x2, then `web` (nginx) once `api` is healthy.
3. Open http://localhost:8080. Only nginx publishes a port; the API is under `http://localhost:8080/api` and the
   health check is `GET http://localhost:8080/api/health`.
4. Reset to the seed: `docker compose down -v`, then `docker compose up --build`.

Check the one-command promise (fresh start, waits for health and the seeded event, prints the elapsed time, exits
non-zero after 5 minutes): `node scripts/smoke.mjs`. It runs `docker compose down -v` first, so it wipes local data.

### Seed accounts

All accounts share one password, set by the variable `SEED_PASSWORD` in `.env.example` (the sample value there is
`Passw0rd!seats`, for this local demo only). To use another password, set `SEED_PASSWORD` in `.env` before the first
start; the seed runs only when the user table is empty, so after a change reset with `docker compose down -v`.

| Email | Role |
|---|---|
| `admin@seats.test` | ADMIN |
| `organizer@seats.test` | USER |
| `alice@seats.test`, `bob@seats.test`, `carol@seats.test`, `dave@seats.test`, `erin@seats.test` | USER |

Seeded events (dates are relative to the time of seeding):

- "Intro to TypeScript" (in 7 days, capacity 3): alice, bob and dave are CONFIRMED; erin is WAITLISTED #1.
- "Product Demo Night" (in 14 days, capacity 20): empty.
- "Morning Standup" (started 1 hour ago, capacity 10): alice is CONFIRMED. Use it to see `EVENT_STARTED`.

Try it (more in `specs/001-seats-app/quickstart.md`): log in as carol and sign up to "Intro to TypeScript" (Waitlist
#2); log in as alice and cancel (erin becomes Confirmed, carol becomes #1, erin gets a "promoted" notification); log in
as admin and change the capacity of that event from 3 to 5.

## 2. Architecture

Modular monolith: one codebase, two processes (`api` for HTTP, `worker` for the outbox relay, consumers and scheduled
jobs), plus nginx in front and Postgres and Redis behind. No microservices: a seat change and its promotion must
commit in one database transaction (R§1).

```mermaid
flowchart LR
  B[Browser: React + Vite SPA] -->|:8080| N[nginx: per-IP limits, CSP, static files]
  N -->|/api| A[api x2: NestJS]
  A -->|one transaction: seats, idempotency result, outbox rows| P[(PostgreSQL 16)]
  A <-->|cache-aside, rate limits, login counters| R[(Redis 7)]
  P -->|outbox_delivery rows| W[worker x2: relay]
  W --> C1[notifications consumer + inbox]
  W --> C2[cache-invalidator consumer]
  W --> C3[user-deletion consumer]
  W --> J[scheduler: promotion sweeper, retention, idempotency cleanup]
  C1 --> P
  C2 --> R
  C3 --> P
  M[migrate: one-shot, migrations then seed] --> P
```

Modules (`api/src/`): `identity` (accounts, login, session), `events` (events, registrations, seats, promotions),
`notifications` (in-app notifications), `admin` (admin use cases that reuse the identity and events domain), `shared`
(kernel and cross-cutting infrastructure), `worker`. Each module has `domain`, `application`, `infrastructure` and
`web` layers: `domain` imports only domain code, `application` imports domain and ports, `infrastructure` implements
the ports, `web` holds controllers and DTOs. A dependency-cruiser test (`api/test/arch/layers.spec.ts`) fails the build
on a violation (R§2).

- **PostgreSQL** is the only source of truth. Seats live as counters on the `event` row (`confirmed_count`,
  `waitlist_count`, `next_seq`) with `CHECK (confirmed_count BETWEEN 0 AND capacity)`. Every seat change takes a
  pessimistic lock on the event row (`FOR UPDATE`) in a short transaction, in one global lock order
  `event -> registration -> app_user` (R§4). A partial unique index allows one active spot per user per event.
- **Waitlist** is FIFO by `seq`. A new sign-up is CONFIRMED only if a seat is free and nobody is waiting (R§6), so
  nobody jumps the queue. One promotion transaction promotes at most 50 people; a sweeper job (every 10 s) finishes
  the rest.
- **Redis cache-aside with a version floor** (R§9): reads go to Redis first, then Postgres; a write raises a `floor`
  version after commit so a slow reader can never refill older data; an `epoch` counter discards everything cached
  before a Redis outage. Seats are never counted in Redis. If Redis is down, pages are served from Postgres.
- **Transactional outbox** (R§7): every change writes its domain event and one `outbox_delivery` row per subscribed
  consumer in the same transaction. A relay in each worker leases rows with `FOR UPDATE SKIP LOCKED`, retries with
  back-off, and marks a row dead after repeated failure (visible to admins, who can retry it). Consumers:
  `notifications` (idempotent through an inbox table), `cache-invalidator`, `user-deletion`.
- **Idempotency keys** (R§5): create event, sign-up, cancel and every admin write require an `Idempotency-Key` header.
  A retry returns the first answer with `Idempotent-Replayed: true`; the same key with a different request is refused
  (422 `IDEMPOTENCY_KEY_MISMATCH`); the result is stored in the same transaction as the effect.
- **If-Match** (optimistic concurrency) on admin edits of events and users: a stale `If-Match` answers 412
  `VERSION_CONFLICT`; a missing one answers 428 `PRECONDITION_REQUIRED` (R§12, R§13).
- **Rate limits** (R§11, profile `default`): nginx 20 req/s per IP; app 300 req/min per IP; register 5 per 10 min per
  IP; login 10 per min per IP plus a failure counter (5 per 15 min); create event 10 per min per user; sign-up and
  cancel 30 per min per user; admin writes 60 per min per user. Over the limit: 429 with `Retry-After`. Behind Docker
  Desktop all browsers may share one source IP, so per-IP limits apply to the whole demo.
- **Soft delete**: business data is never hard-deleted. Cancelling an event or a spot sets a status; deleting a user
  anonymises name and email and frees their spots on events that have not started (the `user-deletion` consumer).
- **Migrations**: MikroORM migrations only (`Migration20261219000000_init.ts`); the one-shot compose `migrate` service
  is the only runner. The schema is generated from the entities, and raw SQL exists only in migration files (R§16,
  R§20).
- **Languages**: English (default and fallback) and Vietnamese, react-i18next. The server sends stable error codes and
  the browser translates them; notifications are stored as key + parameters. A test fails the build when a key exists
  in one language and not in the other (R§15).
- **Admin page** (`/admin`): dashboard; users (search, filter, sort, pages, create, edit, disable, enable, delete,
  reset password, bulk actions, CSV); events (same, plus cancel and capacity change with automatic promotion);
  registrations of an event (add, remove, promotion history); background messages with retry; audit log of every
  admin action. Every admin write has an `Idempotency-Key` and an audit row in the same transaction.
- **Auth**: email and password (bcrypt), JWT HS256 valid 12 h. A `token_version` in the token lets an admin disable or
  delete an account, or the user "log out everywhere", and the token stops working on the next request (R§10).

## 3. Decisions and deviations

Key decisions (R§1; reasons and rejected options are in `research.md`):

| Decision | Why | Rejected |
|---|---|---|
| Modular monolith + worker | a seat change and its promotion commit in one transaction | microservices: sagas or distributed locks for no gain |
| Pessimistic lock on the event row, counters on the row | hot row, very short lock | optimistic retry storms; SERIALIZABLE aborts |
| Idempotency-Key, result stored in the effect transaction | effect and answer commit together | client-only de-duplication |
| Transactional outbox, one delivery row per consumer | no lost or phantom events; one failing consumer never blocks another | publish after commit |
| Redis cache-aside, versioned envelope, invalidate after commit, outbox repair | fresh within 5 s, never older than the database | write-through; seat counters in Redis |
| Redis-backed rate limits, fail-open | shared by the replicas | in-memory limits (wrong with 2 replicas) |
| JWT + `token_version` | simple and revocable | database sessions; JWT without revocation |
| Soft delete + anonymisation | history and positions stay correct | hard delete |
| react-i18next + server error codes | the language can change after the fact | server-rendered text |
| k6 for load tests | scriptable, thresholds fail the run | JMeter, artillery |

**Deviation from the brief: accounts instead of typing a name and an email.** The brief says the attendee enters a name
and an email. Here every attendee has an account, and the sign-up form shows the name and email of the account
(read-only). Reason: the app needs to know who is cancelling, to refuse a second spot for the same person, and to show
that person their own notifications; a name typed into a form cannot do these safely. Consequences: a visitor must
register or log in before signing up (the app returns them to the event afterwards), and public pages never show
emails.

Other assumptions (`spec.md` Assumptions, R§6):

- Every user can organize and attend; the only roles are USER and ADMIN.
- Organizers cannot edit or delete their events; admins can. An event that has started accepts no sign-up or cancel.
- A user who cancels may sign up again; this is a new sign-up at the end of the line.
- No real email or SMS, and no self-service password reset (notifications are in-app).
- Moviq was not emailed with questions; the assumptions are written down instead.

Decisions taken during the build while the author was away, still open for review:
[`docs/review/2026-12-20-decisions-for-review.md`](docs/review/2026-12-20-decisions-for-review.md).

## 4. Trade-off: token in `localStorage`

The web app keeps the JWT in `localStorage` and sends it as `Authorization: Bearer`. This is simple and needs no CSRF
protection, but script injection (XSS) could read the token; an httpOnly cookie would resist that better. Mitigations:
React escapes output and the app does not use `dangerouslySetInnerHTML`; nginx sends `Content-Security-Policy:
default-src 'self'` and other security headers (R§11); the token lives 12 h. Plain log out only discards the token in
the browser, so it stays valid until it expires; "Log out everywhere" (`/account`) revokes it on the server (R§10).
Not done: refresh tokens and httpOnly cookies.

## 5. Tests

Run from the repository root; each `cd` is in a subshell.

| Level | What | Command |
|---|---|---|
| Unit (api) | specs next to the code (`*.spec.ts`, in-memory fakes of the ports) and the architecture test | `(cd api && npx jest --runInBand --selectProjects unit)` |
| Integration (api) | real Postgres and Redis (`api/test/int/*.int-spec.ts`: concurrency matrix, idempotency, outbox, cache, migrations, HTTP) | `docker compose -f docker-compose.test.yml up -d --wait`, then `(cd api && npx jest --runInBand --selectProjects int)`, then `docker compose -f docker-compose.test.yml down` |
| Web | Vitest component and unit specs | `(cd web && npm test)` |
| Coverage | api unit + int merged in one run (needs the test stack above), and web | `(cd api && npm run test:cov)` and `(cd web && npm run test:cov)` |
| End to end | Playwright against the whole compose stack, once in English and once in Vietnamese | `docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build --wait`, then `(cd e2e && E2E_LANG=en npx playwright test)` and `(cd e2e && E2E_LANG=vi npx playwright test)`, then `docker compose -f docker-compose.yml -f docker-compose.e2e.yml down -v` |
| Smoke | fresh `docker compose` start, health and seed visible, elapsed time | `node scripts/smoke.mjs` |
| Load | k6 scenarios L1-L9 (2,000 users on one event, cancel storm, mixed, retry storm, polling, login burst, soak, admin mix), each followed by automatic data checks | `node scripts/load-run.mjs <scenario>`, for example `L1`; for L6: `LOAD_PROFILE=limits node scripts/load-run.mjs L6`. Scenarios: R§18; results: `docs/LOAD_TEST.md` (written after the load run) |
| Stress | L10: a fixed number of requests per second (default 500), 80% sign-ups to one event, then the same data checks | `RPS=2000 node scripts/load-run.mjs L10`; results and findings: [docs/STRESS_TEST.md](docs/STRESS_TEST.md) |

The most important tests are the concurrency ones (`api/test/int/consistency.int-spec.ts`, matrix R§19): many people
signing up for the last seats, cancel against sign-up, admin edits against sign-ups, user deletion against promotion,
duplicate relay deliveries. Reason: overbooking and a lost or doubled promotion are the costliest bugs in this app.

**Coverage gates** (`api/jest.config.ts`, `web/vite.config.ts`): web 95% for lines, branches, functions and
statements; api 95% for lines, functions and statements and 88.5% for branches. A run below the gate fails. Why the api
branch gate is lower, and which files are excluded from the numbers: [`docs/COVERAGE.md`](docs/COVERAGE.md). Measured
figures are not copied here; run the commands above for current numbers.

## 6. Core vs added scope

**Core (the brief):** create event (title, date and time, capacity); event page (details, seats left, attendees,
waitlist); sign-up with confirmed or waitlist and the position; cancel with automatic promotion of the first waiting
person; seed data; one-command run; tests on seat allocation.

**The one optional extra feature (the brief allows one):** the organizer view `/events/:id/manage`: attendees and
waitlist with emails, and the promotion history (who was promoted, because of whose cancellation, when). Reason: it
makes the automatic promotion visible to the organizer.

**Added beyond the brief, by the author's requirements:** authentication and roles; idempotency keys; transactional
outbox with relay, worker and consumers; in-app notifications; Redis cache; rate limiting; versioned migrations; soft
delete; admin console; English and Vietnamese; unit, integration and end-to-end tests with a coverage gate; k6 load
tests with data checks.

## 7. Time spent, and why the scope is larger than 3 hours

**My own time: under 1 hour.** I wrote the requirements, made the design decisions, and answered the clarifying
questions. Everything else (spec, plan, code, tests, review, load tests, documents) was done by Claude Code agents
working from that plan: about 13 hours of active work, about 21 hours elapsed over two days (2026-12-19 to
2026-12-20), measured from the session logs. The core brief (events, sign-up, waitlist, promotion, seed data,
one-command run, tests) is only a small part of that.

**Why the scope is larger.** I was not sure what you expect to see in 3 hours, so I kept the number of features small
but built them the way I design systems at work. A shortcut is fine when a client needs something delivered fast;
otherwise I implement the basics that every production system needs:

- **Idempotency** on every write, so a retried request never acts twice (R§5).
- **A transactional outbox**, so a change and its side effects are never lost or done twice (R§7).
- **Retries with limits**: automatic only where it is safe, with back-off and a maximum (the outbox relay gives up
  after 8 attempts; the web client's limits are in `web/src/api/retry.ts`).
- **Checked input and output**: every request body is validated against a typed DTO and unknown fields are refused;
  every response and error follows one written contract (`specs/001-seats-app/contracts/api.md`), and the error codes
  are shared with the web app.
- **Concurrency safety, cache consistency, rate limits, soft delete and migrations**, with tests for each.

**What is simplified on purpose.** Authentication uses a plain JWT signed by the API, with revocation through a token
version (§4). In production I would follow OAuth 2.0 / OpenID Connect with a separate identity provider. The other
items left out are in §10.

## 8. AI usage notes

I wrote the requirements and the design rules; AI agents (Claude Code) wrote the spec, plan, tasks, code and tests from
them. Nothing counted as done without a test run, every task was test-first, and an independent reviewer agent read
every changed file (50 findings: 34 fixed with a failing test first, 16 kept with written reasons,
`docs/review/2026-12-20-independent-review.md`). Three moments where the output was wrong and was changed:

1. **Tests passed, the product was hard to use.** The first build had no navigation (no Sign in, Account, Admin or
   Sign out links), and every test still passed. Found in review; a header with these links was added, with tests.
   Lesson: green tests do not prove the app is usable, so I also looked at it in the browser.
2. **A security hole under concurrency.** The login and password-change lockout checked the failure counter and only
   then recorded the attempt, so a parallel burst could try about 60 passwords per window instead of 5. Replaced with an
   atomic reservation in Redis before the password check, and a test that sends 6 wrong attempts at once (5 checked, 1 refused).
3. **A wrong test, not wrong code.** A new outbox-retention test expected 3 deleted rows and got 507. Checking the cause
   showed the test's own data setup was wrong (a bulk insert returned one id, not all of them), so the setup was fixed
   and the correct code was left unchanged.

Checked by hand: the concurrency rules (lock, waitlist order, promotion) against the brief, the API walkthrough in the
runbook, the app in a real browser (headed end-to-end run), and every number quoted in these documents against the
result files.

## 9. Part 1 answers

Written answers to the four questions of Part 1: `docs/PART1_ANSWERS.md`. Analysis of Part 2:
`docs/PART2_ANALYSIS.md`.

## 10. Not done

No real email or SMS, no password reset by the user, no refresh tokens or httpOnly cookies, no public deployment, no
microservices.
