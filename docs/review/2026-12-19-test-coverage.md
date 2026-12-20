# Test coverage review — 2026-12-19

## 1. Goal

User, 2026-12-19: "review và đánh giá mức độ cover của test case, bổ sung test case nếu dưới 90%". That means: review the test coverage, and add test cases where it is below 90%.

Scope: `api/` (Jest, unit + int projects) and `web/` (Vitest + jsdom), state after Phase 5 (T066).

## 2. Cause — why the API branch number looks low

- `api/jest.config.ts:4` runs ts-jest with `isolatedModules: true`. With `emitDecoratorMetadata`, TypeScript writes `typeof X === "undefined" ? Object : X` for every typed property, constructor parameter and method parameter of a decorated class. These are the entities, DTOs and controllers.
- Istanbul counts each of those ternaries as 2 branches. Exactly one side runs, decided at import time. No test can reach the other side.
- Count:
  - 306 of the 906 API branches sit on such declaration lines, and 97 of those are never hit.
  - The other 600 are branches in our own code.
  - With metadata counted, the best reachable branch figure is (906 − 97) / 906 = **89.3%**, even if every source branch is covered.
  - So "branches ≥ 90%" is judged on the 600 source branches.
- How the split is made: a heuristic script. A branch counts as metadata when it is a `cond-expr` or `binary-expr` in a file with a decorator, on a field, parameter or signature line. The script was a one-off in a temporary folder (not kept); it runs on `coverage/coverage-final.json`. It is a heuristic, not an Istanbul feature, and the split is approximate.

## 3. Flow

```mermaid
flowchart LR
  A[jest --coverage / vitest --coverage] --> B[coverage-final.json]
  B --> C{branch on a decorated declaration line?}
  C -- yes --> D[metadata: not reachable, reported apart]
  C -- no --> E[source branch: judged against 90%]
  E --> F{file under 90%?}
  F -- yes --> G[add tests: unit with fakes, or int on Docker Postgres 5433 / Redis 6380]
  F -- no --> H[keep]
```

## 4. Example

- `events/web/events.controller.ts:44`, `private readonly runner: CommandRunnerPort`: branch `[10, 0]`. The `Object` side never runs because the type exists at runtime.
- `shared/application/command-runner.ts:198`, an expired IN_PROGRESS claim carrying another body → `IDEMPOTENCY_KEY_MISMATCH`. This is a real source branch. Before this review it was not covered; `command-runner.spec.ts` now covers it.

## 5. Result

### Numbers (all suites green; commands run on the final tree)

| Metric | API before | API after | Web before | Web after |
|---|---|---|---|---|
| Statements | 92.98% (2174/2338) | **96.79%** (2263/2338) | 97.43% | **98.35%** (957/973) |
| Branches, all | 72.29% (655/906) | 82.67% (749/906) | 86.47% (307/355) | **90.02%** (334/371) |
| Branches, source only (§2) | about 79% | **90.00%** (540/600) | n/a (no decorators) | — |
| Functions | 89.83% (486/541) | **93.34%** (505/541) | 94.28% (66/70) | **97.14%** (68/70) |
| Lines | 95.58% (1861/1947) | **97.99%** (1908/1947) | 97.43% | **98.35%** |
| Tests | 252 in 24 suites | **375 in 36 suites** | 91 in 14 files | **100 in 16 files** |

- Commands:
  - API: `cd api && npx jest --runInBand --coverage` → 36 suites, 375 tests passed.
  - Web: `cd web && npx vitest run --coverage` → 16 files, 100 tests passed.
  - Type checks: `npx tsc --noEmit -p tsconfig.json` (api) and `npx tsc --noEmit` (web), both exit 0.
- Thresholds: both commands still exit 1. The configs set a 95% global threshold (`api/jest.config.ts`, `web/vite.config.ts`), and branches/functions are under 95%. The configs were not changed. The 95% figure came from the user's earlier requirement ("cover được trên 95%"); this review's target was 90%.

### Tests added (API)

| File | Cases | Covers |
|---|---|---|
| `src/shared/application/subscriptions.spec.ts` | 16 | every type of `subscribersOf`, `RegistrationCancelled` by reason, `subscriptionTable` merge |
| `src/shared/infrastructure/cache/cache-invalidator.consumer.spec.ts` | 13 | each event type → `raiseFloor` key, `INCR events:gen` / `names:gen`, unknown type, floors only rise |
| `src/config.spec.ts` | 6 | `loadConfig` defaults and overrides, empty string → default, every `assertConfig` problem, 31/32-char secret |
| `src/shared/application/transient-errors.spec.ts` | 8 | `pgCode` (code / sqlState / wrapped), busy SQLSTATEs, pool timeout, deadlock |
| `src/shared/web/validation.pipe.spec.ts` | 8 | every constraint → rule and params, nested dotted fields, unknown constraint, `unknownField`, `UuidParamPipe` |
| `src/shared/web/list-params.spec.ts` | 17 | cursor decode/shape, limit bounds, `parsePositiveInt`, sort allow-list |
| `src/shared/web/roles.spec.ts` | 4 | `AdminGuard`: open route, admin, no user → 401, USER → 403 |
| `src/shared/web/health.controller.spec.ts` | 3 | 200 ok, 503 down, probe throws → 503 |
| `src/events/infrastructure/event-cache.spec.ts` | 9 | summary hit/miss, negative marker, `names:gen` moved, `minVersion`, page/list keys, fail-open counters |
| `src/identity/infrastructure/jwt-authenticator.spec.ts` | 10 | header shapes, wrong secret, bad claims → `UNAUTHENTICATED` |
| `src/identity/infrastructure/redis-login-throttle.spec.ts` | 5 | lock left from GET + PTTL, no TTL → 900 s, empty / null reply, under the limit |
| `src/shared/application/command-runner.spec.ts` | 13 | canonical hash, insert/select race replay, stored refusal without params, BUSY_RETRY after 3 loops, bulk dedupe/sort, item 4xx, UNAUTHENTICATED not stored, outer COMPLETED lost, item replays (null status, non-error body, mismatch, stored code) |
| `change-password` / `logout-all` / `update-preferences` use-case specs | +4 | unknown user → `UNAUTHENTICATED`; user gone at lock time; a password change between check and lock → `INVALID_CURRENT_PASSWORD` |
| `test/int/event-page.int-spec.ts` | +5 | `If-None-Match` list / weak / `*`; `/me` 304; empty pages; unknown event waitlist 404; wrong-shape cursor on 3 routes; cached list page drops a cancelled or started event |
| `test/int/auth.int-spec.ts` | +1 | a valid token for a user that does not exist → 401 |

### Tests added (web)

| File | Cases | Covers |
|---|---|---|
| `src/events/CreateEventPage.spec.tsx` | +2 | 201-char title, start beyond 730 days, empty capacity; another server error → form alert |
| `src/auth/RegisterPage.spec.tsx` | +2 | 101-char name, 255-char email; another server error → form alert |
| `src/app/Layout.spec.tsx` | +1 | the language switcher sets `vi` and stores `seats.lang` |
| `src/auth/form.spec.ts` | 3 | `passwordError`, first message per field, TOO_MANY_ATTEMPTS minutes (params → Retry-After → 60 s) |
| `src/i18n/format.spec.ts` | 1 | `formatNumber` en `100,000` and vi `100.000` |

### Asserts corrected while writing (new tests only; no existing assert changed)

- `command-runner.spec.ts`:
  - My first version expected `{input: undefined}` and `{input: null}` to hash the same.
  - The code (`canonical`, `command-runner.ts:82-93`) drops undefined object keys, the same as `JSON.stringify`, so the two hash differently. I made that guess before reading the function.
  - The case now asserts `[undefined]` ≡ `[null]` inside arrays, and adds a mismatch case for absent vs null fields.
- `CreateEventPage.spec.tsx`: the first version looked up the label "Capacity", which is not the label text. The case now uses the catalog key `events.create.capacity`.

### Files still under 90% (statements or functions)

Each row says why the file stays under 90%.

| File | Now | Why it stays |
|---|---|---|
| `shared/domain/not-implemented.error.ts` | 0% | stub for stories not built yet (Phase 6+); covered once those land |
| `shared/domain/domain-error.ts` | fn 50% | `isDomainError` (`domain-error.ts:22`) has no caller in `src/` or `test/` (grep): dead code. NOTICED, NOT TOUCHED |
| `cache.service.ts` | fn 79.5% | the default logger (`:41`), the `.catch` callbacks for a failing Redis (`:102`, `:148`, `:152`, `:196`), the wait-for-another-refiller loop (`:135`), and `del` (`:182`) with no caller in the read paths built so far |
| `mikro-unit-of-work.ts`, `relay.ts`, `scheduler.ts`, `idempotency.repository.ts` | 85–88% | DB timeout / deadlock retry paths; they need a fault-injecting Postgres |
| `pg-user.repository.ts` | 85.2% | `findById` → null and the `EMAIL_TAKEN` race path; reached only by a concurrent insert |
| web `i18n/index.ts` | br 66.7% | runs once at import; the `localStorage === undefined` (SSR) path cannot run in jsdom |
| web `AccountPage.tsx`, `AuthProvider.tsx`, `LoginPage.tsx`, `Router.tsx` | br 78–89% | non-`ApiError` rethrow and `UNKNOWN_OUTCOME` branches; the files are above 90% on lines |

### Round 2: "Keep 95%, add tests" (user, 2026-12-19)

| Metric | API round 1 → round 2 | Web round 1 → round 2 |
|---|---|---|
| Statements | 96.79% → **97.64%** (2283/2338) | 98.35% → **99.89%** (972/973) |
| Branches, all | 82.67% → 84.21% (763/906) | 90.02% → **95.09%** (368/387) |
| Branches, source only (§2) | 90.00% → **92.00%** (552/600) | — |
| Functions | 93.34% → **95.37%** (516/541) | 97.14% → **98.57%** (69/70) |
| Lines | 97.99% → **98.40%** (1916/1947) | 98.35% → **99.89%** |
| Tests | 375 / 36 suites → **403 / 39 suites** | 100 / 16 files → **117 / 17 files** |

- Web: `npx vitest run --coverage` → **exit 0**; every 95% threshold is met.
- API: `npx jest --runInBand --coverage` → exit 1. Only `branches` misses its threshold (84.21% < 95%); statements, functions and lines pass.
- Both type checks exit 0.

Why the API branch threshold cannot be reached by tests:

- With decorator metadata counted, the ceiling is (906 − 95 never-hit metadata branches) / 906 ≈ 89.5% (§2).
- A trial run with `--coverageProvider=v8` (no config change) gives branches 88.53% (1166/1317) and functions 94.64%. V8 does not remove the problem, and it makes functions worse.

Tests added in round 2:

- API unit:
  - `src/shared/infrastructure/cache/breaker.spec.ts` (5)
  - `src/shared/infrastructure/small-helpers.spec.ts` (12): `scrubError`, `emOf`, `ExportSlot`, `EventAdmission` double release, `RedisRateStore`, `createHooks`, `toDomainError` / `HttpErrorFilter`
  - `command-runner.spec.ts` +5: release or storing a refusal fails, bulk release fails, heartbeat renewal and failure with fake timers
- API int: `test/int/infrastructure.int-spec.ts` (6)
  - the real health probe
  - `lockEvents([])` and `lockUserSet(share)`
  - a second `lockUserSet` refused
  - `IdempotencyRepository.heartbeat` token guard
  - `%` / `_` in a login email
  - the Redis `error` listener
- Web:
  - `AccountPage` +5: must-change notice, required current password, server field error, 502 toast, logout-everywhere failure toast
  - `LoginPage` +2, `RegisterPage` +3 (empty email, 502 toast, unsupported UI language → `en`), `CreateEventPage` +2
  - `EventPage` +3: empty lists, `"<v>-started"` poll with a failing poll keeping the page, signed-in 304 refreshing `/me`
  - `Router` +1: ADMIN on an admin route
  - `auth/useAuth.spec.tsx` (1)

Test-harness change:

- `web/src/test/render-auth.tsx` now wraps pages in `ToastProvider`, as `web/src/main.tsx:32` does.
- Before, toasts went to the no-op default context and could not be asserted.
- No existing assert changed; all 117 web tests pass.

My own test mistakes in round 2, fixed in the tests:

- A wrong error code: `EVENT_FULL` is not an `ErrorCode`; the case now uses `NOT_FOUND`.
- A wrong catalog key: `common.account.logoutAll`; the real key is `logoutEverywhere`.
- An account case that did not wait for the form to load.

Remaining API source-branch misses (48): mostly
- `cache.service.ts` (7): refill wait loop, loader → null;
- `app.module.ts` (5): optional extra modules / consumers / jobs;
- `relay.ts` (5) and `outbox.repository.ts` (4): stop during a poll, missing rows;
- `worker/runtime.ts` (5): option defaults;
- `pg-event-reads.ts` (3): a missing organizer name.

### Round 3: "More tests, then 89%" (user, 2026-12-19)

| Metric | API round 2 → round 3 |
|---|---|
| Statements | 97.64% → **98.33%** (2299/2338) |
| Branches, all | 84.21% → **88.96%** (806/906) |
| Branches, source only (§2) | 92.00% → **99.00%** (594/600) |
| Functions | 95.37% → **95.56%** (517/541) |
| Lines | 98.40% → **98.87%** (1925/1947) |
| Tests | 403 / 39 suites → **432 / 40 suites**, all pass |

- `api/jest.config.ts:37-39`: the branch threshold is now 89 (was 95), with a comment pointing here. Statements, functions and lines stay at 95.
- `npx jest --runInBand --coverage` → **exit 1**: "branches (89%) not met: 88.96%". Statements, functions and lines pass. `npx tsc --noEmit -p tsconfig.json` → exit 0.
- **806/906 is the most tests can reach.** The 100 uncovered branches:
  - 94 are decorator metadata (§2).
  - 3 more are constructor metadata the split script counted as source: `auth.guards.ts:37`, `cache-control.interceptor.ts:10`, `roles.ts:14`.
  - `test-hooks.ts:49` cannot run: the disabled controller replaces `point` (`test-hooks.ts:91`).
  - `relay.ts:132` (event row gone after a successful lease renewal) cannot happen: deleting an event cascades to its deliveries (`Migration20261219000000_init.ts:47`), so the renewal at `relay.ts:130` returns 0 first.
  - `scheduler.ts:49` (tick after stop) is reached only through the bug below.
  - 89% needs 807.

Tests added in round 3:

- API unit:
  - `src/branch-gaps.spec.ts` (7): `loadConfig()` from `process.env`, unknown rate profile, envelope shape, `genReqId` fallback, `isEnum` without values, IP fallback `unknown` in `IpThrottleGuard` and `AuthController.login`, `PgEventReads` names when the user row is missing
  - `command-runner.spec.ts` +1: an item lost its lease, but the row was COMPLETED → its stored answer
  - `validation.pipe.spec.ts` +1: two decorators on one property
- API int, `test/int/infrastructure.int-spec.ts` +19:
  - production wiring boots without test options (`nodeEnv` development); relay and scheduler run with their defaults
  - `findById` → null
  - a non-unique DB error is rethrown; an email race → `EMAIL_TAKEN` from the unique index
  - an outbox message without subscribers is done at once
  - `resetDelivery('abc')` → not-found
  - two retention runs at once
  - retention keeps a done event that still has a dead delivery
  - cache minVersion refill → DB null
  - the lock-holding waiter ignores 4 kinds of bad envelope and serves a valid one written while it waits
  - relay: user-deletion batch, `stop()` mid-batch releases the rest, a late ack or a late failure after a lease takeover changes nothing
- API int, `test/int/migrations.int-spec.ts` +1: `runMigrations(..., {reset: true})`

### Finding (round 3): `Scheduler.stop()` during `start()` leaves an interval running

- **What is wrong:**
  - `Scheduler.start()` (`api/src/worker/scheduler.ts:40-47`) awaits the `job_lease` inserts, then calls `setInterval` and `tick()` without checking `this.stopped`.
  - `stop()` (`:98-103`) clears `this.timer`. If it runs while `start()` is still awaiting, it clears nothing, and `start()` then sets a new interval that nobody clears.
- **Evidence (step 4, ran real code):**
  - a throwaway int test called `s.start()`, then `await s.stop()`, then awaited the start;
  - it printed `timer set after stop: true hasRef: true`;
  - the test was deleted after the run.
- **Rating (`review-correctness.md` §7):**
  - Trigger: the worker gets SIGTERM in the first milliseconds of boot, while lease rows are inserted (infrastructure timing).
  - Likelihood: needs a shutdown inside that window.
  - Impact: every tick returns early (`:49`), so no job runs. But the referenced interval keeps the worker process from exiting until it is killed. No data changes.
- **Proposed fix (no new moving part):**
  - add `if (this.stopped) return;` before `setInterval` in `start()`;
  - RED/GREEN test: `stop()` during `start()` → no timer, and `start()` resolves.
- With the fix, `scheduler.ts:49` stays unreachable, so the branch count does not change.
- **Fixed 2026-12-20 (user: "Fix it now").**
  - `api/src/worker/scheduler.ts:44-45`: `if (this.stopped) return;` before `setInterval` in `start()`.
  - Test: `test/int/scheduler.int-spec.ts`, "edge: stop() while start() is still inserting lease rows → no tick timer is left behind and no job runs". It wraps `setInterval` and expects no interval to have been created after `stop()`.
  - RED: `npx jest --runInBand test/int/scheduler.int-spec.ts --selectProjects int` → 1 failed / 5 passed ("Expected length: 0, Received length: 1").
  - GREEN: `npx jest --runInBand test/int/scheduler.int-spec.ts test/int/infrastructure.int-spec.ts --selectProjects int` → 31 passed. `npx tsc --noEmit -p tsconfig.json` → exit 0.
  - Full run, `npx jest --runInBand --coverage` → 433 passed, 40 suites.
    - Coverage: statements 98.33% (2301/2340), branches 88.97% (807/907), functions 95.56%, lines 98.87%.
    - Exit 1 on branches only. The guard adds one branch and both of its arms run, so the gap to 89% is still one branch.

### After Phase 6 (US4 sign-up, 2026-12-20)
- `npx jest --runInBand --coverage` → 462 passed / 43 suites. Branches 88.94% (853/959): the new code's reachable branches are covered.
  - The new `EventsController` constructor params and module providers added 16 decorator-metadata branches (322 total), 6 of them never hit.
  - So the run is still one branch short of 89%, as decided in §8.
- Web `npx vitest run --coverage` → 129 passed, branches 95.33%, exit 0.

## 6. Risks

| Risk | Likelihood | Effect | Handling |
|---|---|---|---|
| The metadata / source split is a heuristic and could misclassify a real branch | low; every listed source miss was checked against the source line this turn | a real gap reported as metadata | the split script is kept; the raw "all branches" figure is also reported |
| `npm test -- --coverage` exits 1 (95% threshold) | every time | CI red if CI uses the threshold | Decision 8.1 |
| Unit specs with in-memory doubles (`MemoryStore`, Redis double) drift from real behaviour | medium over time | a green unit test while the int test fails | the int specs (`command-runner.int-spec.ts`, `cache.int-spec.ts`) still run on real Postgres / Redis |

## 7. Benefits

- **Idempotency:** every replay and race branch of `CommandRunner` (R§5) now has a test, including bulk items.
- **Cache repair:** cache repair through the outbox (`CacheInvalidatorConsumer`) and the event cache keys (R§9) are covered at unit level. This holds even when Redis counters fail.
- **Shared helpers:** config, validation mapping, list parameters, admin guard and health check each have their own spec. A change in one shows up as a failing test in that file, not only in the int suite.

## 8. Decisions needed

1. **API branch threshold (round 3).** Requirement = 89% (user, "More tests, then 89%"). Problem if kept: 806/906 = 88.96% is the reachable maximum (§5 Round 3), so `npx jest --coverage` stays red by one branch.
   - (a) Set the threshold to 88 (floor under today's 88.96%).
   - (b) Keep 89 and accept a red coverage command.
   - **Decided 2026-12-20: (b), user: "Keep 89".** `api/jest.config.ts` stays at `branches: 89`; `npx jest --coverage` exits 1 on branches (88.96%) until one more branch is covered or the decorator metadata leaves the count.
2. **`Scheduler.stop()` during `start()` (§5 Finding):**
   - (a) Fix it now with the guard and a RED/GREEN test.
   - (b) Leave it as a recorded risk.
   - **Decided 2026-12-20: (a), user: "Fix it now".** Done (§5 Finding).
