# Load test results (R§18, T141-T143)

Run on 2026-12-20, one run per scenario, `node scripts/load-run.mjs <scenario>` (L6: `LOAD_PROFILE=limits node scripts/load-run.mjs L6`).
L10 (a fixed request rate, the stress test: `RPS=2000 node scripts/load-run.mjs L10`) is in section 5.3 and in full in [STRESS_TEST.md](STRESS_TEST.md).
Raw results (every k6 container's summary, the check output, the L8 samples): `load/results/<scenario>.json`.
Numbers below are copied from those files. They are **indicative only**: one laptop runs k6, nginx, 2 api, 2 worker, Postgres and
Redis together (R§17 "Laptop k6 numbers").

## 1. Machine and tools

| Item | Value |
|---|---|
| Host CPU | Intel Core i7-12700, 12 cores / 20 threads (`Get-CimInstance Win32_Processor`) |
| Host RAM | 34,052,255,744 bytes (31.7 GiB) |
| Host OS | Windows 11 Pro 10.0.26100 |
| Docker | Docker Desktop 29.10.1, WSL2 kernel 6.18.58.1-microsoft-standard-WSL2 (`docker info`) |
| Docker VM resources | 8 CPUs, 8,329,527,296 bytes (7.76 GiB) RAM (`.wslconfig`: memory=8GB, processors=8, swap=4GB) |
| k6 | `grafana/k6:latest` = k6 v2.4.0 (go1.27.3), run in Docker (not installed on the host) |
| Other containers running | `qdrant` (about 50 MB, idle). The test DB stack (`seats-test`) was stopped for the runs. |
| Images | `postgres:16` (`max_connections=150`), `redis:7` (`maxmemory 256mb`, `noeviction`), api / worker `node:22-bookworm-slim` |

## 2. Settings

- Stack: project `seats-load` (`docker-compose.yml` + `docker-compose.load.yml`): `api` x 2, `worker` x 2, `web` (nginx) x 1, `db`, `redis`.
  `NODE_ENV=load`; DB and Redis reset by `api/src/load/setup.ts` before every scenario (each scenario starts from a fresh DB).
- App pools (`api/src/config.ts`): write pool 20, read pool 10 per process (api and worker use the same module); `LOCK_TIMEOUT_MS=5000`,
  `STATEMENT_TIMEOUT_MS=15000`, `ADMISSION_WAIT_MS=10000`.
- Rate-limit profile `load` (R§11, all limits x 50): nginx 1,000 r/s, burst 2,000, 2,500 connections per source IP; app "any route"
  15,000 / min per IP, sign-up / cancel 1,500 / min per user, login 500 / min per IP. L6 uses profile `limits` (the default numbers).
- k6 containers: static IPs on `loadnet` (172.30.0.20-24), one source IP per container. Scenarios that need more than one container
  split their users with `SHARD` / `SHARDS` (user i belongs to container i mod SHARDS):
  L1 2, L3 4, L4 2, L5 4, L6 5, L9 4 (the admins run in container 0). Other scenarios use 1 container.
- Table columns "req/s" = sum of the containers' request rates over the test; "p95 / p99" = `http_req_duration` of the **slowest container**
  (exact for one container). "Failed %" = k6 `http_req_failed`, which counts every status >= 400, so expected 404 / 409 / 429 / 503 answers are in it.
  "bad 5xx" = responses 5xx other than 503 (any attempt, retries included): 0 in every run.
- Client rule (contracts/api.md): `load/lib/retry.js` retries a keyed call on 409 `IDEMPOTENCY_IN_PROGRESS` (every 1 s, 10 s total) and on
  503 / 502 / 504 (after `Retry-After` + jitter, max 3).
- Scenario scripts: `load/l1-hot-event.js`, `l2-cancel-storm.js`, `l3-mixed.js`, `l4-retry-storm.js`, `l5-polling.js`, `l6-login-burst.js`,
  `l8-soak.js`, `l9-mixed-admin.js`. Think time of the mixed scenarios: 2-4 s (L3, L9), 2-6 s (L8). L5 polls the event page every 5 s and
  notifications every 15 s (the web's `POLL_MS` and `NOTIFICATIONS_POLL_MS`) with `If-None-Match`.

## 3. Results

| Scenario | VUs | Duration | req/s | p95 / p99 (ms) | Failed % (k6) | bad 5xx | Verdict |
|---|---|---|---|---|---|---|---|
| L1 hot burst | 2,000 (2 x 1,000) | 16.5 s | 162.4 | 13,194 / 13,329 (e2e p95 16,087) | 17.70 (430 retried 503) | 0 | PASS |
| L2 cancel storm | 800 (300 cancel + 500 sign-up) | 10.2 s | 78.5 | 9,708 / 9,973 | 0.00 | 0 | PASS |
| L3 mixed (+ L7 lag) | 2,000 (4 x 500), ramp 10 min + hold 2 min | 725.6 s | 339.3 | 2,039 / 2,183 | 1.67 | 0 | PASS |
| L4 retry storm | 1,000 (2 x 500), 3 sends each | 14.0 s | 255.0 | 11,596 / 11,776 (e2e p95 12,649) | 10.47 | 0 | PASS |
| L5 polling | 2,000 pollers + 50 writers (4 containers), 5 min | 330.0 s | 486.0 | 18.7 / 706.8 (event page p95 12.1) | 0.00 | 0 | PASS |
| L6 limits (profile `limits`) | 500 (5 x 100), logins spread over 10 s | 10.0 s | 50.1 | 51.8 / 56.1 | 90.00 (450 x 429) | 0 | PASS |
| L8 soak | 500 | 1,805.9 s (30 min, full length) | 124.4 | 15.4 / 24.4 | 1.32 | 0 | PASS |
| L9 admin mix | 2,000 (4 x 500) + 5 admins, ramp 10 min + hold 2 min | 741.4 s | 116.9 | 22,968 / 27,799 | 13.05 | 0 | PASS on the R§18 thresholds; see 5.1 |
| L10 stress, 500 /s asked (80% sign-ups to one event) | up to 2,000 (5 containers) | 60 s | 355.7 | 10,302 / 10,507 | 68.15 (mostly 503 BUSY_RETRY) | 0 | FAIL on throughput, data correct; see 5.3 |
| L10 stress, 2,000 /s asked | up to 4,000 (5 containers) | 60 s | 586.1 | 60,002 / 60,003 | 89.12 | 2,544 (nginx 502) | FAIL on throughput, data correct; see 5.3 |

### 3.1 Thresholds (R§18) and checks

| Scenario | Threshold or check | Result |
|---|---|---|
| L1 | `final_failed` = 0 (every request ends 200/201 within 3 retries): 0 | pass |
| L1 | `e2e_ms` p95 < 20,000 ms: 16,087 ms (worst of 2 containers) | pass |
| L1 | `check-l1`: 500 CONFIRMED, 1,500 WAITLISTED, one row per user, every seat below every waiting `seq` | 0 violations |
| L2 | `final_failed` = 0; `e2e_ms` p95 < 20,000 ms: 9,722 ms | pass |
| L2 | `check-l2`: confirmed = 500, 300 promotions (reason CANCEL, the 300 earliest old waiters), 500 newcomers all WAITLISTED behind the old waitlist, waitlist 1,700 | 0 violations |
| L3 | `bad_5xx` = 0 | pass |
| L3 / L7 | `check-lag`: 33,840 notifications, p50 439 ms, p95 965 ms (limit 5,000 ms), max 1,493 ms, 0 dead deliveries | 0 violations |
| L4 | `final_failed` = 0; `replay_not_marked` = 0 (1,000 original answers, 2,000 answers with `Idempotent-Replayed: true`); `e2e_ms` p95 < 20,000 ms: 12,649 ms | pass |
| L4 | `check-l4`: 1,000 rows (1 per user), 500 + 500 split, 1,000 sign-up outbox events (replays ran no effect) | 0 violations |
| L5 | event page `http_req_duration{name:event_page}` p95 < 300 ms: 12.1 ms (the worst of the 4 containers; the others 11.5-11.8 ms) | pass |
| L5 | 304 share (reported): event page 38.7% (46,451 of 119,981), event page + notifications 52.8% (84,451 of 159,981) | reported |
| L6 | every 429 has `Retry-After` and code `RATE_LIMITED` / `TOO_MANY_ATTEMPTS`: 0 misses; `login_429` > 0: 450; only 200 / 401 / 429 answered | pass |
| L6 | 50 logins passed (exactly 10 per source IP = the 10 / min login limit); 450 got 429 | as expected |
| L8 | `bad_5xx` = 0 | pass |
| L8 | `load/sample-stats.mjs`, 31 samples (1 / min, minutes 0-30): anon memory growth minute 5 -> 30 (mean of 3 samples each): api-1 -0.13%, api-2 +0.09%, worker-1 +1.08%, worker-2 +3.06% (limit 10%) | pass |
| L8 | DB connections: max 37 of 150 (`max_connections`); budget 120 = 4 processes x (write pool 20 + read pool 10) | pass |
| L9 | `false_412` = 0 (PATCH `/admin/events/:id` with `If-Match` taken from GET; each admin only touches its own events); `bad_5xx` = 0 | pass |
| L9 | admin operations done: 564 | |
| every run | `drain` (outbox `pending_deliveries` = 0 everywhere) then `check-invariants`: **0 violations**; `check-cache`: **0 mismatches** | pass in all 8 runs (L1, L2, L3, L4, L5, L6, L8, L9) |

L8 is the full 30 minutes of R§18 (not shortened). L8 memory: the anon baselines are api-1 154 MB, api-2 235 MB, worker 92-93 MB.

## 4. How to read the numbers

- L1 / L2 / L4 latencies (9-16 s) are queueing on **one** hot event: sign-ups of one event take its row lock one after the other (R§19 CT-1).
  Some answers came back 503 `BUSY_RETRY` and the client retried them (430 retries in L1, all in one of the two containers); why those requests
  got 503 was not investigated. R§18 expected a drain of 8-16 s for 2,000 users; measured 16.4 s for the slowest sign-up.
- L1 and L4 use two source IPs, not one: from one IP, L4's 3,000 requests in under a second go past nginx's burst of 2,000 (profile `load`)
  and 862 of them got 429 (first L4 try, not counted above, before the split). R§11 says per-IP limits are per source address.
- L3 and L5 use four source IPs because the app limit "any route" (15,000 / min per IP) is below the rate of 2,000 users from one IP
  (L5 alone is 486 req/s, about 29,000 / min).
- L3 p95 of 2 s at 2,000 users is CPU bound: each api process (one Node thread) ran at 92-94% of one core in `docker stats` at minute 6 of the ramp (one sample, 1,200 users).
  Nothing failed (0 bad 5xx, 0 retries), but this laptop has no headroom above 2,000 users at this think time.

## 5. Findings

### 5.1 L9: latency collapses when admins disable / enable / delete users (no threshold missed)

- **What happened:** with the 5 admins on, the same 2,000 users get 116.9 req/s and p95 22,968 ms (L3: 339.3 req/s, p95 2,039 ms). 3,270 `GET`s
  ended outside the expected statuses (`unexpected_status`; reads are not retried by the script; in the first full run the api log shows them as 503, which R§18 allows). The api logged 1,397 `request failed: BUSY_RETRY`
  with `Knex: Timeout acquiring a connection` in the first full L9 run (api-1 901, api-2 496); both api processes sat at 98-100% CPU.
- **Cause (evidence ladder step 4, ran it):** bisection with 3-minute runs (`RAMP=2m HOLD=1m DURATION=3m`, `ADMIN_OPS=<list>`), same stack:

  | Admin operations on | req/s | p95 (ms) |
  |---|---|---|
  | none | 363.2 | 2,207 |
  | capacity, remove, bulk-remove, dashboard | 355.4 | 1,997 |
  | cancel event, bulk-cancel | 379.7 | 1,351 |
  | disable / enable / delete user, bulk users | 95.9 | 26,428 |
  | all | 127.9 | 23,093 |

  The user operations emit `UserUpdated` / `UserDeleted`; the cache invalidator turns each into `INCR names:gen`
  (`api/src/shared/infrastructure/cache/cache-invalidator.consumer.ts:31-35`, R§9 "names:gen INCR ... for UserUpdated/UserDeleted").
  A cached event summary with an older `nv` is read from the DB until it expires, up to 60 s
  (`api/src/events/infrastructure/event-cache.ts:48-52`, recorded there as intended). In the full run `names:gen` ended at 118 (one bump every
  6 s, `redis-cli get seats:v1:names:gen`), so the event page and list reads (about 80% of the traffic) were DB reads all the time.
- **Trigger and likelihood:** an admin disabling / enabling / deleting users (also: any user changing password or logging out everywhere, which emit
  `UserUpdated` too) about once per minute or faster, while thousands of users read events. In the full run it was 118 bumps in 741 s (0.16 per second: 5 admins, 25% of their operations are user operations). That is far above what a person does; it needs a bulk admin job or a script.
- **Not fixed:** no R§18 threshold is missed (invariants 0, cache 0, `false_412` 0, bad 5xx 0), and the behaviour is the documented design of R§9, not a bug.
  A fix is a design decision (see section 7).

### 5.2 Per-IP limits shape the scenarios

The `load` profile is x 50 of the default limits (R§11). Scenarios that put thousands of users behind one IP exceed them (see section 4), so those scenarios use
several k6 containers. This is a property of the test setup, not an app bug.

### 5.3 L10: a fixed request rate on one hot event (2026-12-20)

Full write-up: [STRESS_TEST.md](STRESS_TEST.md).

L10 sends `RPS` requests every second for `DURATION` (k6 `constant-arrival-rate`, 5 containers): 80% are sign-ups to **one**
event (capacity 500), each from a different user with a token, 20% are reads (event list, event page). Profile `stress`
(limits x 1000, nginx 20,000 r/s), so the limiter is out of the way. Script `load/l10-rate.js`; plan `api/src/load/plan.ts` (`L10`).

| Run | Asked | Reached | Requests | Stored sign-ups | Server 5xx (not 503) | 503 BUSY_RETRY | Not started (k6 busy) | Data checks |
|---|---|---|---|---|---|---|---|---|
| 500 /s, before the nginx fix | 500 /s | 500 /s | 44,991 | not counted | 12,117 (nginx 500) | 20,138 | 3,728 | 0 violations, 0 cache mismatches |
| 500 /s | 500 /s | 356 /s | 32,019 | not counted | 0 | most of the 68% failed | 16,358 | 0 violations, 0 cache mismatches |
| 2,000 /s | 2,000 /s | 586 /s | 52,792 | 3,788 (500 confirmed, 3,288 waitlisted) in ~100 s | 2,544 (nginx 502, 60 s timeout) | most of the 89% failed | 95,090 | 0 violations, 0 cache mismatches |

Findings:
1. **nginx connection limit (fixed).** The image default of 1,024 connections per worker ran out (`worker_connections are not enough`)
   and nginx answered 500. `web/Dockerfile` now sets `worker_connections 8192` and `worker_rlimit_nofile 20000`; the re-run had 0 such errors.
2. **One event is the ceiling.** Every sign-up to an event waits for a per-event queue in each API process (8 at a time, at most
   `ADMISSION_WAIT_MS` = 10 s) and for that event's row lock (`SELECT ... FOR UPDATE`, the overbooking guard, at most `LOCK_TIMEOUT_MS` = 5 s).
   When a wait runs out, the API answers 503 `BUSY_RETRY` by design and the client retries (the 503s were not split by cause).
   L1 (2,000 sign-ups as one burst) stored about 120 sign-ups per second on one event; at a sustained 2,000 /s the queue never empties,
   most waits time out, and only about 37 sign-ups per second are stored. The system **stays correct** (no overbooking, no duplicate spot,
   cache = DB) but sheds most of the load.
3. **2,000 requests per second on one event is not supported** on this design and machine. Spread over many events (each its own lock)
   or reads only, the limit is higher; not measured here.

Ways to raise the one-event ceiling (none done, each is a design change): a waiting room / queue in front of a hot event (Redis or a job
queue serialises sign-ups, the user gets "you're in the queue"); fail fast instead of waiting 5 s (a shorter lock timeout or `NOWAIT`,
so the queue doesn't grow); batch sign-ups per event in one transaction; split capacity over several counter rows.

## 6. Reproduce

```
node scripts/load-run.mjs L1            # L2 L3 L4 L5 L8 L9 the same way
LOAD_PROFILE=limits node scripts/load-run.mjs L6
RPS=2000 DURATION=60s node scripts/load-run.mjs L10   # fixed rate; defaults 500 /s, 60 s
SKIP_BUILD=1 RAMP=2m HOLD=1m DURATION=3m ADMIN_OPS=toggle,delete,bulkusers node scripts/load-run.mjs L9   # shortened / bisect
```

Needs Docker with the `seats-test` stack stopped (`docker compose -f docker-compose.test.yml down`) to free memory. Exit code 0 only when every k6
threshold and every check passes. After the runs: `docker compose -f docker-compose.yml -f docker-compose.load.yml --profile k6 down` (no `-v`).

## 7. Decisions needed

1. **L9 / names:gen** (5.1): (a) keep as is and accept that user admin operations make event reads go to the DB for up to 60 s each (R§9 as written);
   (b) bump `names:gen` only when a name can change (rename, delete), not on disable / enable / password / logout-all: needs the invalidator to know the
   reason (a field in the `UserUpdated` payload) and a change of R§9; (c) make a stale `nv` refill the entry instead of reading the DB each time.
   Options (b) and (c) change cache design and need a decision and tests of their own.
2. **Shortened vs full L9 / L3:** both ran at full R§18 length here (ramp 10 min + hold 2 min); nothing was shortened except the L9 bisect runs of 5.1.
