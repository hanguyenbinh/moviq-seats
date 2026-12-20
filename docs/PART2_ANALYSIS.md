# Part 2 — "Seats" take-home: analysis and plan (2026-12-19)

## 1. Goal (from the brief, Moviq assessment PDF, received 2026-12-19)

Small app: organizers create events with limited capacity; attendees sign up; when full they join a
waitlist; when someone cancels, the first person on the waitlist is promoted automatically.

Must cover:
- **Create event:** title, date and time, capacity.
- **Event page:** details, seats left, attendee list, waitlist.
- **Sign up:** name + email; confirmed if room, else waitlisted and shown their position.
- **Cancel:** attendee cancels; first on the waitlist is promoted automatically.

Rules of the assessment:
- Max **3 hours**. Small, working, well-judged > long feature list.
- A few tests where they matter most, with the reason.
- Runs with **one command** (`docker compose up` / `npm run dev`) or a deployed link; seed data.
- Git repo with readable commit history.
- README: setup, assumptions, key decisions + trade-offs, not done / next, time spent.
- README "AI usage notes": 2–3 moments where AI output was rejected/corrected, and what was checked by hand.
- Part 1 answers (draft in `docs/PART1_ANSWERS.md`).
- Optional: one extra feature, with the reason. "Doing none is fine."
- They welcome questions by email; if no reply in time, make an assumption and note it.

## 2. Where the real difficulty is

The feature list is CRUD. The judgement is in **correctness of seat allocation**:

| Risk | Example | Standard design |
|---|---|---|
| Overbooking under concurrent sign-ups | capacity 1, two people click at once → both confirmed | Serialize per event: row lock on the event (`SELECT … FOR UPDATE`) inside one transaction, count confirmed, then insert |
| Lost promotion | cancel and sign-up race; seat freed but nobody promoted, or two promoted | Cancel + promote in the **same** transaction under the same event lock |
| Duplicate sign-up | same email signs up twice | Unique index on `(event_id, lower(email))` for active registrations; return the existing registration (idempotent) |
| Who may cancel (no login) | anyone who knows an email cancels someone else | Capability token: sign-up returns a secret cancel link; cancel requires the token (no email-based cancel) |
| Waitlist position | shown position must be correct and stable | Position = rank among `WAITLISTED` ordered by `(created_at, id)`, computed on read, never stored |

## 3. Assumptions (to write in the README; ask Moviq first if wanted — see §7)

A1. No accounts. Organizer creates an event without login; attendee identity = email. (Auth out of scope for 3 h.)
A2. Cancel is done via a private cancel link/token shown after sign-up (simulates the "email link").
A3. One active registration per email per event; signing up again returns the current status/position.
A4. Cancelling a waitlisted spot just removes it; nobody is promoted.
A5. Promotion is FIFO by sign-up time; the promoted person is "confirmed" immediately (no accept step, no email sent — logged only).
A6. Capacity ≥ 1, title required, date must be in the future at creation. Capacity cannot be edited (no edit feature) — avoids the "reduce below confirmed" case.
A7. Sign-up closed once the event start time has passed.
A8. Attendee list shows name only (email hidden) on the public event page — privacy.

## 4. Proposed stack (decision needed, §7 D1)

Option A (recommended — my strongest stack): **NestJS + PostgreSQL** API, **React + Vite** UI,
`docker compose up` with seed. Postgres gives real row locks for the concurrency test.
Option B (fastest): **Next.js (route handlers) + SQLite/Prisma**, `npm run dev`; fewer moving parts,
but SQLite locking is coarse and less like production.

## 5. Data model (Option A)

- `event(id, title, starts_at, capacity, created_at)`
- `registration(id, event_id, name, email, status CONFIRMED|WAITLISTED|CANCELLED, cancel_token_hash, created_at, promoted_at)`
- partial unique index `(event_id, lower(email)) WHERE status <> 'CANCELLED'`

API:
- `POST /events` · `GET /events` · `GET /events/:id` (seats left, confirmed names, waitlist with positions)
- `POST /events/:id/registrations` → `{status, position?, cancelToken}`
- `POST /registrations/:id/cancel` with token → promotes first waitlisted in the same transaction

## 6. Tests I would write (and why)

1. **Concurrency:** 20 parallel sign-ups for capacity 5 → exactly 5 confirmed, 15 waitlisted with positions 1..15 (the bug that costs real money/trust). Integration test on real Postgres.
2. **Cancel promotes FIFO:** cancel a confirmed spot → waitlist #1 becomes confirmed, others move up.
3. **Cancel waitlisted** → nobody promoted; positions shift.
4. **Duplicate email** (case-insensitive) → same registration, no second seat.
5. **Wrong/missing cancel token** → 403, nothing changes.
6. Validation: capacity < 1, past date, empty name/invalid email → 400.

No UI unit tests (low value for this size); one Playwright happy path only if time remains.

## 7. Decisions needed

- **D1 Stack:** DECIDED 2026-12-19 — Option A, NestJS + Postgres (+ React UI, docker compose). User: "NestJS + Postgres".
- **D2 Questions to Moviq:** send an email with A1, A2, A5 as questions before starting, or just document the assumptions. (I will not send email for you; I can draft it.)
- **D3 Delivery:** GitHub public repo / zip; deployed link or only `docker compose up`.
- **D4 Extra feature (optional):** none (recommended), or "organizer sees a promotion log / CSV export".

## 8. Time plan (3 h)

| Block | Time |
|---|---|
| Scaffold, compose, schema + seed | 30 min |
| Sign-up / cancel / promote with locking + tests 1–5 | 60 min |
| Create event + event page UI | 50 min |
| Validation, error states, test 6 | 20 min |
| README (assumptions, decisions, AI notes, time) | 20 min |

## 9. Next step

After D1–D4: run the spec-driven flow in this folder (`speckit-specify` → `clarify` → `plan` → `tasks`),
then implement only after you say ok on `tasks.md`.
