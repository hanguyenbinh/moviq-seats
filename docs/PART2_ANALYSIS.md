# Part 2 — "Seats" take-home: analysis

Written on 2026-12-19 before any code, and updated on 2026-12-20 with what was finally built. Each section shows the
first idea and, where it changed, the final design and why.

## 1. Goal (from the brief, Moviq assessment PDF, received 2026-12-19)

A small app: organizers create events with a limited capacity; attendees sign up; when an event is full they join a
waitlist; when someone cancels, the first person on the waitlist is promoted automatically.

It must cover:

- **Create event:** title, date and time, capacity.
- **Event page:** details, seats left, attendee list, waitlist.
- **Sign up:** name and email; confirmed if there is room, otherwise waitlisted and shown their position.
- **Cancel:** an attendee cancels; the first person on the waitlist is promoted automatically.

Rules of the assessment:

- About **3 hours**. A small, working, well-judged app is worth more than a long feature list.
- A few tests where they matter most, with the reason.
- Runs with **one command** (`docker compose up` or `npm run dev`) or a deployed link; seed data included.
- A git repository with a readable history.
- README: setup, assumptions, key decisions and trade-offs, not done / next, time spent.
- README "AI usage notes": 2–3 moments where AI output was rejected or corrected, and what was checked by hand.
- Part 1 answers ([PART1_ANSWERS.md](PART1_ANSWERS.md)).
- Optional: one extra feature, with the reason ("doing none is fine").
- Questions by email are welcome; without a reply in time, make an assumption and write it down.

## 2. Where the real difficulty is

The feature list looks like simple create / read / update / delete. The hard part is **keeping the seats correct when
many people act at the same moment**. A web server handles many requests in parallel, so two clicks that arrive a few
milliseconds apart run at the same time. Code that is correct for one user at a time can still produce wrong data.

Each risk below has: what goes wrong in a simple design, what the user and the database end up with, how this app
prevents it, and the test that proves it. The tests are in `api/test/int/consistency.int-spec.ts` and run against a
real PostgreSQL and Redis.

### 2.1 Overbooking: two people get the last seat

**The simple design.** Sign-up is "read, check, write" with no lock:

1. read how many people are confirmed;
2. if that is less than the capacity, save the person as CONFIRMED.

**What goes wrong.** An event has capacity 1 and 0 confirmed. Ann and Bob click "Sign up" at the same moment:

| Time | Ann's request | Bob's request |
|---|---|---|
| t1 | reads confirmed = 0 | |
| t2 | | reads confirmed = 0 (Ann is not saved yet) |
| t3 | 0 < 1 → saves Ann as CONFIRMED | |
| t4 | | 0 < 1 → saves Bob as CONFIRMED |

**Result.** The database holds two CONFIRMED rows for one seat, and both Ann and Bob see "Confirmed". Each answer is
true to what was saved; the saved data itself breaks the rule "confirmed ≤ capacity". Two people have a promise for
one seat, and someone must later tell one of them "sorry, you do not have a seat after all". This is the costliest
bug in this app, and it appears exactly when a popular event opens and many people click at once.

**How this app prevents it.**

- Every seat change runs in one short database transaction that first **locks the event row**
  (`SELECT … FOR UPDATE`). Bob's request waits at t2 until Ann's transaction has committed. It then reads
  confirmed = 1, sees the event is full, and puts Bob on the waitlist as #1.
- The seat counters live on the event row, and the database has a **safety net**:
  `CHECK (confirmed_count >= 0 AND confirmed_count <= capacity)`. Even if some code forgot the lock, the database
  would refuse the second seat.
- The answer is sent **only after the commit**, so what the user sees is always what is stored.

**Proof.** Test CT-1 ("parallel sign-ups on one event never overbook"): 10 people sign up at once for 3 seats → exactly
3 confirmed and 7 waitlisted at positions 1 to 7. Load test L1 sent 2,000 users at one event and
the data check after it found 0 overbooked seats ([LOAD_TEST.md](LOAD_TEST.md)).

### 2.2 Lost or doubled promotion

**What goes wrong.** Capacity 1: Ann is confirmed, Bob is waitlisted #1.

- *Lost:* Ann cancels. The cancel is saved, then the server crashes before the separate "promote Bob" step runs. The
  seat stays empty while Bob waits forever.
- *Doubled:* Ann's cancel is sent twice (a double click, or a retry after a timeout). Both requests read "Ann is
  confirmed", both free her seat, and both promote someone: Bob and the next person in line now hold seats for one
  freed seat, which is overbooking again.

**How this app prevents it.**

- Cancel and promotion happen in the **same transaction** under the same event lock
  (`api/src/events/application/free-seat.service.ts`). Either both are saved or neither is.
- The second cancel waits for the lock, then sees Ann's row is already CANCELLED and frees nothing.
- One transaction promotes at most 50 people (`MAX_PROMOTIONS`, `api/src/events/domain/event.ts:103`), so a large
  capacity increase cannot hold the lock for long; a sweeper job (every 10 s) promotes the rest.

**Proof.** CT-3 (two cancels of the same row promote once), CT-6 (capacity increase and a cancel together promote
each waiting person once), CT-24 (the sweeper on two workers promotes each person once).

### 2.3 Jumping the queue

**What goes wrong.** Capacity 1: Ann is confirmed, Bob is waitlisted #1. Ann cancels and, at the same moment, Carol
signs up. If Carol's request sees the free seat before the promotion runs, Carol takes the seat and Bob, who waited
first, is still waiting.

**How this app prevents it.** A new sign-up is CONFIRMED only if a seat is free **and nobody is waiting**
(`waitlist_count = 0`). Otherwise the newcomer joins the end of the waitlist. With the event lock, Carol's request
runs either before Ann's cancel (Carol is waitlisted #2, then Bob is promoted) or after it (Bob already holds the
seat, Carol is waitlisted #1). In both orders Bob gets the seat.

**Proof.** CT-4 (a cancel and a sign-up together never let the newcomer jump the waitlist), CT-25 (a sign-up in the
gap left by a capped promotion is waitlisted, not seated).

### 2.4 The same person signs up twice

**What goes wrong.** Ann double-clicks "Sign up", or opens two tabs. Two requests each check "is Ann already
registered?", both see "no", and both save a spot: Ann holds two seats, or a seat and a waitlist place.

**How this app prevents it.** A **partial unique index** in the database allows one active spot per person per event:
`UNIQUE (event_id, user_id) WHERE status <> 'CANCELLED'`. The second insert fails and the user gets
409 `ALREADY_SIGNED_UP`. After cancelling, Ann may sign up again; that is a new spot at the end of the line.

**Proof.** CT-2 (the same user signing up twice in parallel gets one spot).

### 2.5 Who may cancel a spot

**What goes wrong.** The brief has no login: attendees type a name and an email. If cancel only asks for an email,
anyone who knows Ann's email can cancel her seat.

**First idea.** No accounts; sign-up returns a secret cancel link, and cancel needs that secret.

**Final design.** Every attendee has an account and must log in. A user can cancel **only their own** spot
(`DELETE /api/events/:id/registrations/me`; the server takes the user from the token, never from the request). The
sign-up form shows the account's name and email read-only. This is a deliberate deviation from the brief, explained
in README §3: it also lets the app refuse a second spot for the same person and show each person their own
notifications.

### 2.6 A wrong or jumping waitlist position

**What goes wrong.** If position is "row number in a list sorted by sign-up time", two people who sign up in the same
millisecond can swap places between page loads, and a person may see "#2" and later "#1" without anyone leaving.

**First idea.** Compute the position on read, ordered by `(created_at, id)`.

**Final design.** Each registration gets a **sequence number** `seq` from the event row (`next_seq`), taken under the
event lock, so the order is fixed at sign-up and can never tie. Position is computed on read as
"1 + number of WAITLISTED rows of this event with a lower `seq`" (`api/src/events/web/events.controller.ts:273`).
Positions therefore have no gaps: when #1 is promoted, everyone behind moves up by one.

**Proof.** CT-1: 10 parallel sign-ups for 3 seats → 3 confirmed and 7 waitlisted at positions 1 to 7, no gaps and no
repeats.

### 2.7 Risks added by the wider scope

The final app does more than the brief (accounts, admin console, cache, background worker), and each addition brings
its own way to go wrong:

| Risk | Example | How this app prevents it | Proof |
|---|---|---|---|
| A retried request acts twice | the phone loses signal after "Sign up"; the app retries; without protection the second request is a second action | every write needs an `Idempotency-Key`; the result is stored in the same transaction as the effect, and a retry gets the first answer back with `Idempotent-Replayed: true` | CT-19, CT-28, CT-29 |
| A side effect is lost or sent twice | the seat is saved but the server dies before creating Bob's "promoted" notification | transactional outbox: the change and its events are written in one transaction; a worker delivers them with retries and back-off (max 8 attempts) | CT-16, CT-17, CT-26 |
| The cache shows older data than the database | a slow request refills the cache with "3 seats left" after a sign-up made it 2 | cache-aside with a version floor raised after each commit; an older value is refused | CT-21, CT-22 |
| Two admins overwrite each other | both open the same event, both change it; the last save silently wins | admin edits need `If-Match`; the second answers 412 `VERSION_CONFLICT` | CT-9, CT-10 |
| Capacity cut below the confirmed count | an admin sets capacity 2 while 3 people are confirmed | refused with 409 `CAPACITY_BELOW_CONFIRMED`, also when sign-ups happen at the same moment | CT-5 |
| A deleted user gets promoted | an admin deletes Bob while his promotion is running | the promotion takes a share lock on the user and skips deleted users | CT-11, CT-27 |

## 3. Assumptions: first idea and final decision

| # | First idea (2026-12-19) | Final decision | Why it changed |
|---|---|---|---|
| A1 | No accounts; identity = email | accounts with email and password; roles USER and ADMIN | needed to know who cancels, to block a second spot, and to show personal notifications (§2.5) |
| A2 | Cancel with a secret link shown after sign-up | cancel your own spot after logging in | follows from A1 |
| A3 | One active spot per email per event | one active spot per **account** per event (partial unique index) | same rule, keyed by account |
| A4 | Cancelling a waitlisted spot promotes nobody | unchanged; people behind move up one place | — |
| A5 | First in, first out; promoted people are confirmed at once, no email | unchanged; the promoted person gets an in-app notification | notifications came with accounts |
| A6 | Capacity ≥ 1, title required, date in the future; capacity cannot be edited | capacity 1–100,000; organizers cannot edit, **admins can** (raising it promotes at once; cutting below the confirmed count is refused) | the admin console was added (§2.7) |
| A7 | No sign-up after the event starts | no sign-up **and no cancel** after the start (`EVENT_STARTED`) | a cancel after the start would promote someone into an event that is already running |
| A8 | Public pages show names only, never emails | unchanged; emails only on the organizer's manage page and in the admin console | — |

## 4. Stack

**Decided 2026-12-19** (user: "NestJS + Postgres"): NestJS 11 API with MikroORM on PostgreSQL 16, a React + Vite web
app, everything started with Docker Compose. Postgres gives real row locks, which the concurrency rules above need.
Redis 7 was added later for the cache and the rate limits.

The rejected option was Next.js with SQLite and Prisma (`npm run dev`): fewer moving parts, but SQLite locks the
whole database file, which is far from how a production system behaves under concurrent writes.

## 5. Data model

The first draft stored a name and an email on each registration and counted seats with a query. The final model
(full detail in `specs/001-seats-app/data-model.md`):

- `app_user`: accounts (unique email, ignoring case), role, status, `token_version` for logging out everywhere.
- `event`: title, start time, capacity, status, and the **seat counters** `confirmed_count`, `waitlist_count`,
  `next_seq`, protected by the CHECK in §2.1.
- `registration`: event, user, status (`CONFIRMED`, `WAITLISTED`, `CANCELLED`), `seq`, who cancelled it; one active
  row per user per event (§2.4).
- `promotion`: who was promoted, because of whose cancellation, and why (cancel, admin removal, capacity increase,
  user deletion, sweeper).
- Plus `notification`, the outbox tables (`outbox_event`, `outbox_delivery`, `inbox`), `idempotency_key`,
  `job_lease` and `admin_audit`.

## 6. Tests: planned and built

| Planned on 2026-12-19 | Built |
|---|---|
| 20 parallel sign-ups for capacity 5 → 5 confirmed, 15 waitlisted at positions 1–15 | CT-1 on real Postgres (10 people, 3 seats → 3 confirmed, positions 1–7), and load test L1 with 2,000 users |
| Cancel promotes first in, first out | unit tests and CT-3, CT-4 |
| Cancelling a waitlisted spot promotes nobody | unit tests |
| Duplicate sign-up → one spot | CT-2 |
| Wrong cancel token → 403 | replaced: only the owner can cancel (accounts) |
| Validation: capacity < 1, past date, empty fields → 400 | unit and HTTP tests |
| One Playwright happy path, if time remains | 30 end-to-end tests, run in English and in Vietnamese |

The final suite: 1,239 API tests (unit and integration), 449 web tests, 30 end-to-end tests per language, and nine
k6 load scenarios, each followed by a data check (README §5).

## 7. Decisions and their outcome

| Decision | Outcome |
|---|---|
| D1 Stack | NestJS + Postgres + React, Docker Compose (§4) |
| D2 Ask Moviq before starting | not sent; the assumptions are written down instead (§3, README §3) |
| D3 Delivery | public GitHub repository, run locally with one command (`node scripts/start.mjs`, see [RUNBOOK.md](RUNBOOK.md)) |
| D4 Optional extra feature | the organizer's manage page: attendees and waitlist with emails, plus the promotion history |

Decisions taken during the build are listed, each with how to undo it, in
[review/2026-12-20-decisions-for-review.md](review/2026-12-20-decisions-for-review.md).

## 8. Time

The 3-hour plan of 2026-12-19:

| Block | Time |
|---|---|
| Scaffold, compose, schema and seed | 30 min |
| Sign-up, cancel and promote with locking, tests 1–5 | 60 min |
| Create event and event page UI | 50 min |
| Validation, error states, test 6 | 20 min |
| README (assumptions, decisions, AI notes, time) | 20 min |

That plan covered the brief only. The scope was then widened on purpose; the real time and the reasons are in
README §7.
