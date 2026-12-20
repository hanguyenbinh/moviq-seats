# Independent review of the whole change (T147)

## 1. Goal
User, 2026-12-20: "keep going and continue until end… follow the standard". T147 of `specs/001-seats-app/tasks.md`: independent review of
the whole diff (`review-correctness.md` §4, coverage manifest); fix or record every finding.

## 2. How it ran
- The project is not a git repo, so "the whole diff" = every source file of the project.
- Five read-only reviewers (fresh context, given the contract `spec.md` / `research.md` / `data-model.md` / `contracts/api.md`, the
  `review-correctness.md` checklist and the known-findings list D1–D33; never my conclusions). Each returned a per-file manifest.
- Every finding was rated by `review-correctness.md` §7 (trigger, likelihood, impact) before any fix. Fixes were made test-first
  (RED on an assertion, then GREEN) by me and three coder subagents with disjoint files; I re-ran every suite myself (section 6).

## 3. Coverage manifest

| Reviewer | Scope | Final state |
|---|---|---|
| R1 | `api/src/events/**`, `api/src/shared/application/**` | all non-spec files `read` |
| R2 | `api/src/shared/infrastructure/**`, `api/src/worker/**`, `api/src/worker.ts`, `api/src/notifications/**`, `api/src/load/**` | all non-spec files `read` |
| R3 | `api/src/identity/**`, `api/src/shared/web/**`, `api/src/shared/domain/**`, `api/src/*.ts`, `web/nginx.conf.template`, compose files, Dockerfiles | `read`, except type-only files: `shared/domain/validation-rule.ts`, `not-implemented.error.ts`, identity application ports (interfaces) |
| R4 | `api/src/admin/**` | `read`, except type-only: `application/{event,user,ops}-reads.ts` (interfaces), `admin-audit.entity.ts`, `web/health.controller.ts` (`@AdminOnly` checked by grep) |
| R5 | `web/src/**`, `e2e/support/**`, `e2e/playwright.config.ts`, `scripts/*.mjs`, `load/**` | `read`, except `pages/{NotFound,Forbidden}Page.tsx` (static), test helpers |

Files of money, authorisation, transactions or external calls: all `read` (no money in this app).

## 4. Findings and outcome
Severity follows my §7 rating, not the reviewer's word. "Fixed" means a new test failed first and passes now.

| Id | Finding | Rating (trigger / likelihood / impact) | Outcome |
|---|---|---|---|
| R4-M1 | `POST /admin/outbox/:id/:consumer/retry` had no actor re-check under the user lock (`admin/application/retry-delivery.use-case.ts:14`), unlike every other admin write (R§4) | direct API call by a just-disabled / demoted admin; deterministic gap; audit row under a revoked actor | **Fixed** (me): `lockAdminSet` first. `retry-delivery.use-case.spec.ts` RED 3 failed → GREEN |
| R1-F1 | Upper-case uuid in a path / body passed through unchanged → cache floor raised on another key, admission per string, unbounded cache keys (`shared/web/validation.pipe.ts:72`) | any client, direct call; stale reads past the 5 s promise | **Fixed** (A1): pipe and DTOs lower-case uuids. RED 4 failed → GREEN 21 |
| R1-F3, R2-F5 | Malformed cursor (36 dashes, year 0000) reached Postgres → 500 (`events.controller.ts:52-53`, `notifications.controller.ts:10-11`, audit cursor) | anonymous direct call; 500 instead of 400 | **Fixed** (A2): shared strict `isCursorUuid` / `isCursorTimestamp`. RED 30 failed → GREEN 55 |
| R1-F2 | Attendees, waitlist and `promotedName` showed the stored "Deleted user" instead of `name: null, deleted: true` (contracts/api.md:9) | normal use after a user deletion | **Fixed** (A3) api + web. RED api 5 / web 1 failed → GREEN. `organizerName` kept as the string (api.md:71 types it as string; spec FR-045) |
| R1-F5 | Promotion sweeper: one failing event stopped the batch every tick (`promotion-sweeper.job.ts:29-52`, R§7 own tx per event) | a lock timeout on the oldest event; waitlists stuck | **Fixed** (A4): per-event catch + log. RED 1 failed → GREEN 9 |
| R1-F7 | Start time checked before the user-lock wait → sign-up / cancel could commit up to 5 s after the start (R§6) | lock contention with an admin write on the same user | **Fixed** (A5): clock re-read after the lock. RED 2 failed → GREEN 26 |
| R4-m9 | Admin CSV export ignored a repeated `?sort` (lists answer 400) | direct call | **Fixed** (A6) |
| R4-m8 | Bulk-remove checked the event (404) before the Idempotency-Key, unlike sibling bulk routes | direct call | **Fixed** (A7). RED 3 failed → GREEN 3 |
| R4-m2 | Case variants of one uuid passed bulk de-duplication | direct call | **Fixed** (A1 DTO + B3 runner lower-case) |
| R2-F1 | Outbox retention starved behind 500 dead-parked events and deleted ≤ 500 per hour (`outbox.repository.ts:80-99`, R§7, CT-23) | deterministic once 500 old events have a dead delivery; tables grow forever | **Fixed** (B1): candidate query excludes dead (query builder, no raw SQL), batches until short / 30 s. Unit RED 5 failed → GREEN 5; int `outbox-retention.int-spec.ts` 2 passed (its seed helper was wrong — `insertMany` returns one id — fixed by me; asserts unchanged) |
| R2-F2 | Cache `dirty` cleared before the epoch INCR succeeded; INCR had no timeout (`cache.service.ts:59-62`, R§9) | Redis failure then a failed INCR (infrastructure) | **Fixed** (B2): no new moving part. RED 3 failed → GREEN 22 |
| R3-m2 | A bulk item that lost its lease was stored for 24 h as a failed item (`command-runner.ts:233-236, 309-311`, R§5) | infrastructure stall | **Fixed** (B3): stops the run with 503 `BUSY_RETRY`; retry replays finished items. RED 3 failed → GREEN 51 |
| R3-m1 | Password-change (and login) lockout: check-then-record let a parallel burst try ~60 passwords per window (R§10) | signed-in user (stolen token) by direct calls; security | **Fixed** (B4): atomic reserve (Redis MULTI INCR) before bcrypt, released on success. RED 6 failed → GREEN 85 |
| R3-m4, R3-M1 (part) | Config: NaN numbers and unknown rate-limit profiles accepted; in production, demo `change-me` secrets, equal secrets and test profiles accepted | operator error | **Fixed** (B5). RED 5 failed → GREEN 14 |
| R3-M1 (part) | Web published on all interfaces with public demo secrets | anyone on the LAN of a demo machine | **Fixed** (B7): `127.0.0.1:8080:80`. Not run in Docker yet (T148 smoke) |
| R3-m3 | `X-Powered-By: Express` sent | any request | **Fixed** (B6). RED 1 failed → GREEN 2 |
| R4-m3/m4 | CSV export: deadline before the first byte → generic 500; error after the first byte swallowed without a log | slow DB / client | **Fixed** (B8): deadline → 503 `BUSY_RETRY`; mid-stream error logged. RED 3 failed → GREEN. "Client gone before the first byte" kept: existing test `csv-export.abort.spec.ts` requires the throw |
| R1-F4 | First response of sign-up / cancel / create (and admin PATCH event, admin add registration) was built after commit from the read pool (R§5: built from data read inside the effect tx) → a busy read pool answered 503/500 for a committed write; the answer could differ from what was committed | normal use under load (read pool 10 connections) | **Fixed** (D1): the effect returns the body read inside its tx; replay unchanged. RED 10 + 4 failed → GREEN 111 |
| R1-F6 | `GET /events` on a cold cache opened up to 100 per-row snapshot transactions | anonymous request with Redis down / cold | **Fixed** (D2): one batched DB read for all misses; per-key cache rules unchanged. RED 8 failed → GREEN 157 |
| R2-F4 | Cache-invalidator acked a delivery although Redis refused the repair (`raiseFloor` swallows) | Redis timeout at repair time | **Fixed** (D3): consumer uses `raiseFloorStrict` → delivery retries. RED 13 failed → GREEN 36 |
| R2-F7 | A relay tick error left the rest of the leased batch invisible for the 60 s lease | DB blip during renew / ack | **Fixed** (D4): remaining rows released. RED 4 failed → GREEN 11 |
| R5-B1 | **No in-app navigation**: header had no Sign in / Register / Account / Create event / Admin / Sign out (`web/src/app/Layout.tsx:13-21`); anonymous event page had no way to sign in | every visitor, every time (deterministic) | **Fixed** (C1): header nav by role + "Sign in to register" on the event page. RED 6 failed → GREEN |
| R5-M1 | Event page showed only the first page of attendees / waitlist (`queries.ts:94-98`) | events with > 50 attendees | **Fixed** (C2): "Load more" with cursor. RED 3 failed → GREEN 7 |
| R5-M2 | Admin event form crashed the app when the start field was cleared (`EventDrawer.tsx:188`); no ErrorBoundary | normal admin use | **Fixed** (C3): field error, no throw; app-level `ErrorBoundary`. RED → GREEN 4 |
| R5-M3 | `mustChangePassword` never routed to `/account`; `/notifications` hung on "Loading…" (contracts/api.md:13-15, 36) | every admin-created / reset user | **Fixed** (C4): `PasswordGate` redirects to `/account`. RED 4 failed → GREEN 5 |
| R5-M4 | nginx 429 (code only) rendered `errors.RATE_LIMITED` without `retryAfter` on non-admin screens (`auth/form.tsx:42-48`) | any nginx rate limit | **Fixed** (C5): one helper fills `retryAfter` from params → header → 1. RED 4 failed → GREEN 4. I also made the English text plural-aware ("1 second") and corrected the new test's expectation, which had recorded "1 seconds" |
| R5-M5 | "Load more" double click duplicated rows; a failed load-more replaced the list (`queries.ts:128-152`, NotificationsProvider, useAdmin) | normal use | **Fixed** (C6): in-flight guard, de-dupe by id, rows kept on error. RED 4 failed → GREEN 4 |
| R5-m4 | `crypto.randomUUID()` outside `try` → button stuck disabled in a non-secure context | http on a LAN IP | **Fixed** (C7): `newIdempotencyKey` with fallback, inside `try`. RED 6 failed → GREEN 6 |
| R5-m5 | Promotion reason shown as a raw enum in both languages | normal use | **Fixed** (C8): en/vi labels. RED 2 failed → GREEN 2 |
| R5-m10 | Boot `GET /me` failure (5xx / network) signed the user out in the UI (contracts/api.md:33: only 401 does) | server blip at page load | **Fixed** (C9): keeps the token, shows retry. RED 2 failed → GREEN 3 |
| R5-m11 | URL ids interpolated raw into API paths | crafted link | **Fixed** (C10): `encodeURIComponent`. RED 3 failed → GREEN 3 |
| R5-m3 | Admin action kept a stale Idempotency-Key after later successes → a later identical intent could replay an old answer | network failure first | **Fixed** (C11): any success clears kept keys. RED 1 failed → GREEN 2 |
| R5-M6, m17 | `load-run.mjs` could report L8 PASS without a soak verdict (stale or missing samples file), and a k6 shard without a summary did not fail the run | load tooling | **Fixed** (C12): samples cleared first; missing verdict / summary fails. RED 3 failed → GREEN 8 |
| — | `web/scripts/copy-contracts.mjs` failed `npm run lint` (`console` / `process` undefined) | lint | **Fixed** (me): `/* global console, process */` |

## 5. Kept (recorded, not fixed)
Rated by `review-correctness.md` §7: no deterministic or normal-use bug, no security hole, no standard violation; a fix would add a moving
part or is performance only with no requirement behind it.

| Id | Finding | Why kept |
|---|---|---|
| R3-M1 (rest) | Demo compose ships public demo secrets and a known seed admin password | the brief's local demo (README, research R§11); now bound to localhost and refused in production (B5, B7) |
| R3-m5 | Email lookup uses `ILIKE` (no index on `lower(email)` used); JS vs DB lower-casing could differ for rare code points | performance only at this scale; the bypass is unproven; a fix needs an expression query (raw SQL is not allowed, R§20) |
| R3-m6 | Change-password accepts the same password | spec does not require a different password |
| R4-m1 | `LAST_ADMIN` can never fire (actor is always an active admin); disabling an admin locks all admin rows | R§4 text mandates it; harmless |
| R4-m5, m6, m7 | Dashboard reads every event; `full` filter switches title sort to JS order; N+1 waitlist position counts on admin lists | performance / ordering detail; no requirement broken at the tested sizes (L9 passed) |
| R1-F8 | Bulk runs take no per-event admission | R§3 lists admin seat writes; bulk items still take the event lock; no threshold missed in L9 |
| R2-F3 | Reconnect epoch INCR failure only logged | needs Redis restore of an older snapshot plus a failed INCR on every client |
| R2-F6 | Built-in jobs ignore the abort signal; hourly jobs can run once per worker | all built-in jobs are idempotent deletes (recorded as the job contract) |
| R2-F8 | Worker shutdown has no overall timeout | relay and job leases expire (60 s / 30 s); delivery is at-least-once |
| R2-F9, F10 | `check-invariants` cannot see a double ack; `check-lag` `Math.max(...)` on > 100k samples | load tooling; outside current sizes |
| B8 (part) | CSV: a client gone before the first byte still throws to the filter | the existing test `csv-export.abort.spec.ts` requires that throw |
| R5-m1, m2, m6, m7, m8, m9 | read-your-writes on attendee lists, admin drawer panels not refreshed after add/remove, `reg*` params shared across drawers, filter draft reset on URL change, ManagePage tab not in URL, poll ordering | UI polish; data heals on the next poll (≤ 5 s) or reload |
| R5-m12, m13 | toasts never auto-dismiss; export object URL revoked right after click | UI polish |
| R5-m14, m15, m16 | L5 does not poll `/events/:id/me`; L3/L5/L8/L9 gate only on bad 5xx (as R§18 says); soak evaluator has no minimum duration | load tooling matches R§18 as written |
| C1 decision | The "Manage event" link is shown to an admin, or when the signed-in user's name equals `organizerName` (the public event has no organizer id, api.md:73) | a wrong guess lands on 403; the server enforces ownership |
| C4 (part) | `/notifications` rendered alone still shows "Loading…" for a gated user (existing test `NotificationsPage.spec.tsx:202` asserts it); in the app the gate redirects to `/account` | existing assertion |


## 6. Result
Final gate (T148), all run by me on the final tree, 2026-12-20:

| Check | Command | Result |
|---|---|---|
| API types | `cd api && npx tsc --noEmit` and `npx tsc -p tsconfig.build.json --noEmit` | clean |
| API lint + layers | `cd api && npm run lint` | clean; "no dependency violations found (234 modules)" |
| API tests | `cd api && npm run test:cov` (unit + int, real Postgres / Redis) | 125 suites, 1239 passed, 0 failed; lines 99.43 %, branches 88.96 % (gate 88.5 %), functions 97.73 % |
| Web types / lint | `cd web && npx tsc --noEmit && npm run lint` | clean |
| Web tests | `cd web && npm run test:cov` | 51 files, 449 passed; branches 95.09 % (gate 95 %) |
| e2e | stack `seats-e2e` up, `E2E_LANG=en npx playwright test`, `E2E_LANG=vi npx playwright test`, then `down -v` | en 30 passed, vi 30 passed |
| Smoke | `node scripts/smoke.mjs` | OK in 14.2 s (limit 300 s; images were cached). No existing `seats_*` volume was deleted (checked `docker volume ls` first) |
| Live check | `curl -sI http://127.0.0.1:8080/api/health`; browser at `http://localhost:8080/` | 200, no `X-Powered-By`; header shows Sign in / Register |

Not run after the review fixes: the k6 load scenarios (Phase 17 numbers are from before these fixes).

