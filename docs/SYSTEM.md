# Seats — system and features

Seats is an event sign-up app with a fair waitlist. Organizers create events with a limited number of seats. People
sign up; when an event is full they join a waitlist and see their place in line. When someone with a seat cancels,
the first person on the waitlist gets the seat automatically, in the same database transaction.

To run it on your machine, see [RUNBOOK.md](RUNBOOK.md). Deeper design notes: [README.md](../README.md) §2–§4, the
design documents in `specs/001-seats-app/`, and the Vietnamese business-logic description
[SEATS_LOGIC.vi.md](SEATS_LOGIC.vi.md).

## 1. Who uses it

| Role | Who | What they can do |
|---|---|---|
| Visitor | not logged in | browse events, open an event page, see seats left, attendees and waitlist (names only, never emails); register or log in |
| User | any registered account | everything a visitor can, plus: create events, sign up, cancel, see their notifications, manage their account; organizers also see the manage page of their own events |
| Admin | role `ADMIN` | everything a user can, plus the admin console: manage users, events and registrations, watch background messages, read the audit log |

Every user can be both an organizer and an attendee. The only roles are USER and ADMIN.

## 2. Features

### 2.1 Events and seats (core)

- **Create an event** (`/events/new`): title, date and time, capacity (1 or more). The creator is the organizer.
- **Event list** (`/`): upcoming events with seats left, paged.
- **Event page** (`/events/:id`): details, seats left, confirmed attendees and the waitlist in order, each list with
  "Load more".
- **Sign up**: you get a seat (CONFIRMED) only if a seat is free **and** nobody is waiting; otherwise you join the
  waitlist (WAITLISTED) and see your position (#1, #2, …). Nobody can jump the queue.
- **Cancel**: frees your spot. If you had a seat, the first person on the waitlist is promoted in the same
  transaction, and everyone behind moves up one place.
- **One spot per person per event.** After cancelling you may sign up again; you go to the end of the line.
- **Started events** accept no sign-up and no cancel (`EVENT_STARTED`).
- **Organizer view** (`/events/:id/manage`): attendees and waitlist with emails, plus the promotion history (who was
  promoted, because of whose cancellation, when). This is the one optional extra the brief allows.

### 2.2 Accounts

- Register with name, email and password; log in; the session is a JWT valid for 12 hours.
- **Account page** (`/account`): change password, choose the language, "Log out everywhere" (revokes every token of
  the account at once).
- An admin can reset a password (the user must change it at next login), disable, enable or delete an account. A disabled or deleted
  account is logged out on its next request.
- Deleting a user keeps history correct: name and email are anonymised, and their spots on events that have not
  started are freed (with promotion of the waitlist).

### 2.3 Notifications

- In-app notifications (`/notifications`) when you get a seat, join the waitlist, are promoted from the waitlist, are
  removed by an admin, or an event you joined is cancelled. Unread count in the header; mark one or all as read.
- Stored as a key plus parameters, so they show in the language the reader chooses, not the language of the writer.
- No real email or SMS.

### 2.4 Admin console (`/admin`)

- **Dashboard**: users (active, disabled), events (upcoming, past, cancelled, full, with a waitlist), seats and
  waitlist places, sign-ups today, the events closest to full, and pending or failed background messages.
- **Users**: search, filter, sort, pages; create, edit (with version check), disable, enable, delete, reset password;
  bulk actions; CSV export; a user's registrations.
- **Events**: same list tools; edit, change capacity (raising it promotes from the waitlist at once), cancel an
  event, bulk cancel, CSV export; promotion history.
- **Registrations of an event**: add a person, remove one or many (with promotion), CSV export.
- **Messages**: background deliveries (outbox) that failed for good, with a "Retry" button.
- **Audit log**: every admin action, who did it and when.

### 2.5 Languages

English (default) and Vietnamese, switchable at any time. The server sends stable error codes and the browser
translates them. A test fails the build if a text exists in one language and not the other.

## 3. Guarantees (what cannot go wrong)

| Guarantee | How |
|---|---|
| No overbooking, ever | seat counters on the event row with a database `CHECK (confirmed_count BETWEEN 0 AND capacity)`; every seat change locks the event row (`FOR UPDATE`) in one short transaction |
| Fair, first-in-first-out waitlist | waitlist ordered by a sequence number; a new sign-up never takes a seat while someone is waiting |
| Promotion is never lost or doubled | cancel and promotion commit together; a sweeper job finishes large promotions (more than 50 at once) |
| A retried request does not act twice | create event, sign-up, cancel and every admin write need an `Idempotency-Key`; a retry returns the first answer with `Idempotent-Replayed: true` |
| No lost side effects | transactional outbox: the change and its events are written in one transaction; a worker delivers them with retries and back-off |
| The cache never shows older data than the database | Redis cache-aside with a version floor raised after each commit and an epoch for Redis outages; if Redis is down, pages come from Postgres |
| Two admins cannot overwrite each other | admin edits need `If-Match`; a stale version answers 412 `VERSION_CONFLICT` |
| Abuse is limited | rate limits in nginx (per IP) and in the app (per IP and per user), 429 `RATE_LIMITED` with `Retry-After`; repeated failed logins or password changes answer 429 `TOO_MANY_ATTEMPTS` for a while |
| Nothing is hard-deleted | cancelling sets a status; deleting a user anonymises them |

Concurrency is tested against real Postgres and Redis (`api/test/int/consistency.int-spec.ts`), and under load with
k6 (up to 2,000 users on one event, see [LOAD_TEST.md](LOAD_TEST.md)). A stress test at a fixed rate (L10, [STRESS_TEST.md](STRESS_TEST.md)) shows the
limit: one event saves about 120 sign-ups per second; above that the API answers 503 "busy, retry", and the data stays correct.

## 4. Architecture

A modular monolith: one codebase, two kinds of process, plus nginx in front and Postgres and Redis behind.

```mermaid
flowchart LR
  B[Browser: React SPA] -->|localhost:8080| N[nginx: static files, /api proxy, per-IP limits, CSP]
  N -->|/api| A[api x2: NestJS]
  A -->|one transaction: seats, idempotency result, outbox rows| P[(PostgreSQL 16)]
  A <-->|cache, rate limits, login counters| R[(Redis 7)]
  P -->|outbox deliveries| W[worker x2]
  W -->|notifications, cache invalidation, user deletion| P
  W --> R
  M[migrate: one-shot, migrations then seed] --> P
```

| Service (docker-compose.yml) | Role |
|---|---|
| `db` | PostgreSQL 16, the only source of truth |
| `redis` | Redis 7: cache, rate-limit counters (data can be lost safely) |
| `migrate` | runs once: database migrations, then the seed (only when there are no users) |
| `api` ×2 | NestJS HTTP API on port 3000 (inside the network only) |
| `worker` ×2 | outbox relay, consumers (notifications, cache-invalidator, user-deletion), scheduled jobs (promotion sweeper, retention, idempotency cleanup) |
| `web` | nginx serving the built React app and proxying `/api`; the only published port, `127.0.0.1:8080` |

Code layout (`api/src/`): modules `identity`, `events`, `notifications`, `admin`, `shared`, `worker`, each in layers
`domain` → `application` → `infrastructure` / `web`. A dependency-cruiser test fails the build when a layer imports
the wrong way.

## 5. Tech stack

| Part | Choice |
|---|---|
| API | Node.js 22, NestJS 11, TypeScript, MikroORM (PostgreSQL driver), ioredis, JWT (HS256), bcrypt |
| Database | PostgreSQL 16, MikroORM migrations (`api/src/shared/infrastructure/migrations/`) |
| Cache and limits | Redis 7 |
| Web | React, Vite, React Router 6, react-i18next |
| Tests | Jest (API unit and integration), Vitest (web), Playwright (end to end, English and Vietnamese), k6 (load) |
| Run | Docker Compose; nginx 1.27 |

## 6. API overview

All routes are under `http://localhost:8080/api`. Full contract: `specs/001-seats-app/contracts/api.md`.

| Area | Routes |
|---|---|
| Health | `GET /health` |
| Auth | `POST /auth/register`, `POST /auth/login` |
| Me | `GET /me`, `PATCH /me/preferences`, `POST /me/password`, `POST /me/logout-all` |
| Events | `GET /events`, `POST /events`, `GET /events/:id`, `GET /events/:id/me`, `GET /events/:id/attendees`, `GET /events/:id/waitlist`, `GET /events/:id/manage` |
| Sign-up | `POST /events/:id/registrations`, `DELETE /events/:id/registrations/me` |
| Notifications | `GET /notifications`, `POST /notifications/read` |
| Admin | `/admin/dashboard`, `/admin/health`, `/admin/users…`, `/admin/events…`, `/admin/events/:id/registrations…`, `/admin/outbox…`, `/admin/audit` |

Errors have one shape with a stable `code`, for example `EVENT_STARTED`, `ALREADY_SIGNED_UP`, `VERSION_CONFLICT`,
`RATE_LIMITED`. A full event is not an error: the sign-up goes to the waitlist. The full code list is in the contract
and a test checks it against both languages.

## 7. Not included

No real email or SMS, no password reset by the user (an admin resets it), no refresh tokens or httpOnly cookies, no
public deployment, no microservices.
