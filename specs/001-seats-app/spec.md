# Feature Specification: Seats — event sign-up with waitlist

**Feature Branch**: `001-seats-app`
**Created**: 2026-12-19 · **Updated**: 2026-12-19 (Redis cache, consistency, admin page — via `speckit-specify`)
**Status**: Draft
**Input**: Moviq Fullstack Engineer Assessment, Part 2 (PDF, received 2026-12-19) + user decisions in this thread.

Sources: **(S)** = the Moviq brief; **(U)** = user, 2026-12-19; **(Std)** = named standard design.
User rule for basic features (U, 2026-12-19): "choose the way most people choose, by the standard" — so basic rules
below are standard choices recorded as decisions, not questions.
Note on technical terms: the user set technical requirements (auth, idempotency, outbox, Redis, test coverage, load);
they are kept here as requirements, by the user's decision, and described by outcome where possible.

## Clarifications

### Session 2026-12-19
Resolved by the user rule "basic features → standard choice, no questions" (U 2026-12-19); no question asked.
- Q: What happens to events whose organizer is disabled or deleted? → A: The events stay as they are (attendees keep their spots); the organizer shows as "Deleted user" after deletion; only an admin can cancel them (Std: deleting an account never silently deletes other people's bookings).
- Q: What must the system record so problems can be found? → A: Structured logs with a request id that follows each change into its background messages; a health page with database, cache and background-message status; counts of failed messages on the admin dashboard (Std observability basics).
- Q: What accessibility level do the pages meet? → A: WCAG 2.1 AA basics: labelled form fields, keyboard use, visible focus, text contrast ≥ 4.5:1 (Std).

## User Scenarios & Testing

### User Story 1 — Account: register and log in (P1)
Every user can organize (create events) and attend (sign up). (U "implement authentication … simple")
**Acceptance**:
1. Given no account, When I register with name, email, password, Then I am logged in.
2. Given an account, When I log in with a wrong password, Then I see "Invalid email or password".
3. Given an email already registered, When I register again, Then I see "Email already registered".
4. Given an admin disabled or deleted my account, When I make my next request, Then I am logged out.

### User Story 2 — Organizer creates an event (P1)
(S "title, date and time, capacity")
**Acceptance**:
1. Logged in, title + future start + capacity ≥ 1 → the event exists and I land on its page.
2. Logged out → sent to log in.
3. Past start or capacity 0 → validation error.

### User Story 3 — Event page (P1)
(S "event details, seats left, the attendee list and the waitlist")
**Acceptance**:
1. Anyone sees title, start, capacity, seats left, confirmed names, waitlist names with positions; lists are paged.
2. Logged in and signed up → I see "Confirmed" or "Waitlist #N" and a Cancel button.
3. A cancelled event shows "This event was cancelled" and no Sign up button.

### User Story 4 — Sign up (P1)
(S "If there is room they are confirmed. Otherwise they join the waitlist and see their position.")
The form shows my name and email (from my account, read-only).
**Acceptance**:
1. Seats left > 0 → Confirmed, seats left −1.
2. Seats left = 0 → waitlisted with my position.
3. Already have an active spot → no second spot; "You are already signed up" + current status.
4. Many people at once for the last seats → never more confirmed than capacity.

### User Story 5 — Cancel and automatic promotion (P1)
(S "the first person on the waitlist is promoted automatically")
**Acceptance**:
1. I am Confirmed and the waitlist is not empty → I cancel → waitlist #1 is Confirmed at once; others move up.
2. I am waitlisted → I cancel → nobody promoted; people behind me move up.
3. After cancelling I may sign up again as a new sign-up.

### User Story 6 — Organizer view of attendees and promotions (P2, the optional extra feature)
(U Q11 "Organizer view of promotions")
**Acceptance**: the creator sees attendees and waitlist with emails and the promotion history; anyone else is refused.

### User Story 7 — Notifications (P2)
**Acceptance**: after sign-up I get a notification with my status; when promoted I get "You were promoted"; when an
admin cancels the event or removes me I am told; a repeated delivery never shows twice.

### User Story 8 — Safe retries (P1)
**Acceptance**: a repeated create / sign-up / cancel / admin action (network retry, double click) has the effect once
and returns the same answer; reusing the same retry key for a different request is refused.

### User Story 9 — Fast pages that are never wrong (P1)
(U 2026-12-19 "use Redis for data read often … ensure data consistency")
**Acceptance**:
1. Given an event page is opened by many people, Then it loads fast without reading the database each time.
2. Given a seat change or an admin edit commits, Then within 5 seconds every reader sees the new data (normally at once).
3. Given the fast store is down, Then pages still load correctly (slower), and no wrong data is shown afterwards.

### User Story 10 — Many people changing data at once (P1)
(U 2026-12-19 "ensure data consistency when multi users update, delete")
**Acceptance**:
1. 2,000 people sign up for one event at once → no overbooking, no duplicate spot, positions without gaps.
2. Users cancel, admins edit capacity, remove attendees and cancel events at the same time → after all of it, every
   event's numbers match its attendee rows, and no confirmed seat is lost or given twice.
3. Two admins edit the same event at once → the second one is told the event changed and sees the new values;
   nothing is silently overwritten.

### User Story 11 — Admin console (P1)
(U 2026-12-19 "simple admin page … but complete: create, edit, delete … lists with filter and pagination … suggest what
is missing"). Simple look, complete operations.

**11a Dashboard**: totals (users, active users, events upcoming / past / cancelled, confirmed, waitlisted, sign-ups
today), events closest to full, system health (pending / failed background messages).

**11b Users**: list with search (name, email), filters (role, status, created date range), sort (name, email,
created), pagination; create a user (name, email, temporary password, role); edit name, email, role; disable /
enable; delete (soft delete: personal data anonymised, active spots cancelled with promotion, history kept);
reset password (admin sets a temporary one); view a user's registrations.

**11c Events**: list with search (title), filters (status upcoming / past / cancelled, start date range, organizer,
"full" / "has waitlist"), sort (start, created, title, fill rate), pagination; create an event for any organizer;
edit title, start, capacity; cancel event (soft delete; everyone notified); view detail.

**11d Registrations of an event**: confirmed and waitlist lists with search, filter by status, pagination; add a
user (normal sign-up rules: confirmed or waitlisted); remove an attendee (promotion applies); promotion history.

**11e Background messages**: list with filters (status pending / delivered / failed, type, date), retry a failed one.

**11f Audit log**: every admin action (who, what, target, before → after, when), filters (admin, action, target type,
date range), pagination.

**Suggested basics included** (U "còn thiếu gì nữa mày suggest"): bulk actions (disable / enable users, cancel
events, remove attendees), CSV export of the current filtered list (users, events, attendees), confirm dialog with
the target's name before every delete / cancel / disable / bulk action, filters and page kept in the URL
(shareable, survive refresh), empty / loading / error states, toast after every action, keyboard-accessible forms.

**Acceptance (sample per area; full list in the plan's test matrix)**:
1. A normal user opening any admin page or admin API is refused (403); a logged-out visitor is sent to log in.
2. Users list: searching "ali" with role = USER, page 2 of 20 per page, sorted by email → only matching rows, correct
   total, URL holds the filters.
3. Edit event: capacity 10 → 12 with 3 waitlisted → the first 2 are promoted at once; 10 → 5 with 8 confirmed →
   refused "Capacity cannot be below confirmed (8)".
4. Cancel event → status Cancelled, all spots cancelled, attendees notified, sign-up refused afterwards.
5. Delete user → cannot log in, name/email anonymised, their confirmed spots freed and waitlist promoted.
6. Bulk disable 3 users → all 3 disabled in one action; one audit row per user.
7. CSV export of a filtered list → file holds exactly the filtered rows.
8. Admin cannot disable, delete or demote themself or the last admin.

### User Story 12 — Two languages (P2)
(U 2026-12-19 "support multi language")
**Acceptance**:
1. Given English is shown, When I switch to Tiếng Việt, Then every text, error and date on the page changes at once without reload.
2. Given I chose Vietnamese and log in on another device, Then the app opens in Vietnamese.
3. Given a sign-up fails because the event started, Then the message appears in my chosen language.
4. Given a notification was created while I used English, When I switch to Vietnamese, Then it reads in Vietnamese.

### Edge Cases
- Sign-up / cancel after start → "Event has already started"; on a cancelled event → "Event was cancelled".
- Admin edits an event that changed meanwhile → "This event was changed by someone else" + fresh values.
- Admin removes an attendee who cancelled a moment earlier → "Not signed up" (no double promotion).
- Deleted user's old session → logged out on the next request.
- Event not found / user not found → not-found page.
- Too many requests → "Too many requests, try again in N s".

## Requirements

### Functional Requirements
Accounts and access
- **FR-001** Register with name, email (valid, unique, case-insensitive), password (8–72 bytes in UTF-8, so a Vietnamese password may hold fewer than 72 letters); stored hashed (U auth; Std).
- **FR-002** Log in with email + password; session token expires; plain JWT bearer (U 2026-12-19).
- **FR-003** Roles USER and ADMIN; admin pages and actions only for ADMIN; enforced on the server (U admin; Std RBAC).
- **FR-004** A disabled or deleted user's sessions stop working on their next request (Std session revocation).

Events and seats
- **FR-005** Logged-in users create events: title, future start, capacity whole number ≥ 1 (S; U Q12).
- **FR-006** Organizers cannot edit or delete events; admins can (U Q7; U admin "create, edit, delete").
- **FR-007** Anyone sees the event list and pages; public pages never show emails (S; U Q6).
- **FR-008** Sign-up: Confirmed if confirmed < capacity, else Waitlisted; name and email come from the account (S).
- **FR-009** One active spot per user per event; repeat returns the existing spot (U Q2).
- **FR-010** Waitlist is first-come, first-served (S); while anyone is waiting, a new sign-up joins the waitlist even if a seat is momentarily free (Std FIFO).
- **FR-011** Users cancel only their own spot; admins can remove any attendee (Std owner-only; U admin).
- **FR-012** Freeing a confirmed seat by cancel or admin removal promotes waitlist #1 in the same step (S; U Q4). Deleting a user frees their spots on events not yet started, with the same promotion, within 5 s; a deleted user is never promoted.
- **FR-013** A cancelled user may sign up again as new (U Q8).
- **FR-014** Sign-up and cancel refused after start or on a cancelled event (Std).
- **FR-015** Capacity increase promotes from the waitlist FIFO; decrease below confirmed is refused (Std: never drop a confirmed seat silently).
- **FR-016** Event deletion is a soft cancel: event kept, all spots cancelled, attendees notified (Std soft delete; U "delete").
- **FR-017** User deletion is a soft delete with anonymised name/email; spots on events not yet started are cancelled with promotion (FR-012); spots on started events stay as history and show "Deleted user" (Std GDPR-style erasure).
- **FR-018** Business data is never hard-deleted (Std; U "deletion").
- **FR-045** Disabling or deleting an organizer leaves their events and attendees unchanged; a deleted organizer is shown as "Deleted user" (Clarification 2026-12-19).
- **FR-046** Every request has an id carried into its background messages and logs; a health page reports database, cache and background-message status (Clarification 2026-12-19).
- **FR-047** Pages meet WCAG 2.1 AA basics: labelled fields, keyboard use, visible focus, contrast ≥ 4.5:1 (Clarification 2026-12-19).

Organizer and notifications
- **FR-019** The event creator sees emails and promotion history of their event; nobody else except admins (U Q11).
- **FR-020** In-app notifications for: confirmed, waitlisted (position), promoted, removed by admin, event cancelled; no real email (S scope; U outbox).

Reliability and consistency
- **FR-021** Create event, sign-up, cancel and every admin write accept a retry key; a retry has the effect once and returns the first answer; same key with a different request is refused (U idempotency; Std Idempotency-Key).
- **FR-022** Every data change records its domain event in the same commit; delivery after commit, at least once, with retries; each consumer handles an event once (U outbox; Std transactional outbox + idempotent consumer).
- **FR-023** Often-read data (event pages, event lists, session checks) is served from a fast cache; the database stays the only source of truth; after any committed change readers see fresh data within 5 s; a cache outage never shows wrong data (U Redis; Std cache-aside).
- **FR-024** Concurrent updates and deletes never break: confirmed ≤ capacity, one active spot per user per event, counts equal to rows, each freed seat promotes exactly one person (U consistency).
- **FR-025** Two edits of the same record at once → the later one is refused with the current values, never a silent overwrite (Std optimistic concurrency).
- **FR-026** Rate limits per IP, per user and per login email; over the limit → "try again in N s" (U rate limiter).
- **FR-027** Schema changes only through versioned migrations (U "database versioning").
- **FR-028** Clean architecture; one modular monolith plus a background worker; no microservices (U).

Admin console (U admin)
- **FR-029** Dashboard per 11a.
- **FR-030** Users: list, search, filter, sort, paginate, create, edit, disable/enable, soft delete, reset password, view registrations (11b).
- **FR-031** Events: list, search, filter, sort, paginate, create, edit, cancel, view (11c).
- **FR-032** Registrations: list, search, filter, paginate, add user, remove attendee, promotion history (11d).
- **FR-033** Background messages: list, filter, retry failed (11e).
- **FR-034** Audit log of every admin action with before/after values, personal fields (name, email) shown as redacted; list, filter, paginate (11f); written in the same commit as the action.
- **FR-035** Bulk actions, CSV export of filtered lists, confirm dialogs, URL-kept filters (suggested basics, 11).
- **FR-036** An admin cannot disable, delete or demote themself or the last admin (Std).

Languages (U 2026-12-19 "support multi language")
- **FR-039** The whole web app, admin pages included, is available in English and Vietnamese; English is the default
  and the fallback for a missing text.
- **FR-040** A language switcher on every page; the choice is kept on the device and on the user's account, so it
  follows them after login on another device; the first visit uses the browser language when it is one of the two.
- **FR-041** Error messages are shown in the chosen language from the server's stable error codes; the server
  never sends user-facing text that the browser cannot translate.
- **FR-042** Dates, times and numbers follow the chosen language's format (e.g. `19/12/2026 19:00` in Vietnamese,
  `Dec 19, 2026, 7:00 PM` in English), in the viewer's time zone.
- **FR-043** In-app notifications are shown in the reader's current language (stored as a message key + values,
  not as finished text). CSV exports use the chosen language for column headers.
- **FR-044** A check fails the build when a text key exists in one language but not the other.

Quality
- **FR-037** Unit, integration and end-to-end tests; coverage > 95% for API and web; build fails below (U).
- **FR-038** Stress tests for 1,000–2,000 concurrent users with automatic data checks after each run (U).

### Key Entities
- **User**: name, email, role, status (active / disabled / deleted), password hash, session version, preferred language.
- **Event**: title, start, capacity, confirmed count, waitlist count, status (scheduled / cancelled), version, creator.
- **Registration**: user, event, status (confirmed / waitlisted / cancelled), sign-up time, cancel time, cancelled by (self / admin / system).
- **Promotion**: event, promoted registration, the registration that freed the seat, time.
- **Notification**: user, event, kind, message key + values (rendered in the reader's language), read time.
- **Audit entry**: admin, action, target, before, after, time.
- **Domain event message** (outbox), **retry record** (idempotency), **processed message** (inbox) — technical records.

## Success Criteria
- **SC-001** A reviewer runs the app with one command and sees seeded data in under 5 minutes.
- **SC-002** 2,000 simultaneous sign-ups for 500 seats: exactly 500 confirmed, 1,500 waitlisted with positions 1–1,500, in 100% of runs.
- **SC-003** Under mixed load of 2,000 users with admin edits running, every data check passes after the run.
- **SC-004** Event page opens in under 0.3 s (95th percentile) with 2,000 people viewing it.
- **SC-005** After any change, all readers see fresh data within 5 s, also during and after a cache outage; with the cache stopped, 0 wrong pages.
- **SC-006** An admin finds a user by email and disables them in under 30 s; a filtered CSV export of 2,000 rows in under 5 s.
- **SC-007** Test coverage above 95% for API and web.

## Assumptions (sourced; all appear in the README)
- No roles beyond USER / ADMIN; every user can organize and attend (Std; U auth).
- No real email/SMS, no self-service password reset, organizers cannot edit/delete their events (S scope; U Q7).
- Seed data: demo users, one admin, demo events; test passwords in the README (S "seed data").
- Public GitHub repo, `docker compose up` (U Q10); assumptions documented instead of emailing Moviq (U Q9).
- Total effort well above the brief's 3 hours by the user's choice; the README states the real time (S; U).
