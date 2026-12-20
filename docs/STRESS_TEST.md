# Stress test (L10): a fixed request rate on one hot event

Run on 2026-12-20. Script `load/l10-rate.js`, driver `scripts/load-run.mjs`, raw results `load/results/L10-500.json` and
`load/results/L10-2000.json`. The other load scenarios (L1–L9) are in [LOAD_TEST.md](LOAD_TEST.md).

## 1. Goal

The question was: *can the system handle 2,000 requests per second?* The load tests L1–L9 answer a different question
(2,000 **users** at the same time, with pauses between clicks), and the highest rate they reached was 486 requests per
second. L10 sends a **fixed number of requests every second**, whatever the response time, and you choose the number:

- `RPS`: requests per second, default **500**;
- `DURATION`: how long, `60`, `60s` or `2m`, default **60 s**;
- **80%** of the requests are sign-ups to **one** event (capacity 500), **20%** are reads.

## 2. How it works

```mermaid
flowchart TD
  A[node scripts/load-run.mjs L10] --> B[build api + web images]
  B --> C[stop api / worker / web; reset DB and Redis]
  C --> D["setup: 1 event (capacity 500) + RPS x DURATION x 0.8 users,<br/>each with a ready 12 h token (no login during the test)"]
  D --> E[start 2 api + 2 worker + nginx; wait for /api/health]
  E --> F["5 k6 containers (5 source IPs), each sends RPS / 5 per second"]
  F --> G{each request}
  G -->|4 of 5| H["POST /api/events/:id/registrations<br/>one user each, own Idempotency-Key"]
  G -->|1 of 5| I["GET /api/events or GET /api/events/:id"]
  H --> J{server}
  J -->|seat free| K[201 CONFIRMED]
  J -->|full| L[201 WAITLISTED, next position]
  J -->|too busy| M[503 BUSY_RETRY + Retry-After: 1<br/>client retries the same key, max 3 times]
  F --> N[after the run: drain outbox, check invariants, check cache]
  N --> O[PASS only if k6 thresholds and every check pass]
```

Details:
- **Nobody logs in during the test.** Setup creates one account per planned sign-up (24,000 at 500 /s for 60 s; 96,000 at
  2,000 /s) and writes a token for each to the data file. So every sign-up comes from a different person, as on a real
  launch, and the test measures sign-ups and reads, not logins (L6 tests logins).
- **Constant arrival rate.** k6 starts a new request on schedule even when earlier ones are still waiting. When all its
  virtual users are busy it cannot start one: that is counted as `dropped_iterations`. A high count means the system
  was slower than the rate asked for.
- **Retries follow the API contract:** a 503 `BUSY_RETRY` or a 502 / 504 is sent again with the same Idempotency-Key after
  `Retry-After` + jitter, at most 3 times, so a retry can never sign the same person up twice.
- **Profile `stress`:** the rate limits are x 1,000 and nginx allows 20,000 requests per second, so the test measures the
  system, not the limiter. Production refuses this profile (`api/src/config.ts`, test in `api/src/config.spec.ts`).
- **Pass / fail:** k6 thresholds `bad_5xx == 0` (no server error other than 503) and `final_failed == 0` (every sign-up
  ends 200 / 201 after retries), plus the three data checks below.

Data checks after every run:
1. **drain**: waits until every outbox event is delivered (notifications, cache updates).
2. **check-invariants**: confirmed <= capacity, the event counters equal the rows, one active spot per user, waitlist
   positions with no gaps, every promotion matches a cancel.
3. **check-cache**: every cached value in Redis equals the database.

## 3. How to run

```
node scripts/load-run.mjs L10                          # 500 requests per second for 60 s
RPS=2000 node scripts/load-run.mjs L10                 # 2,000 per second
RPS=1000 DURATION=2m SKIP_BUILD=1 node scripts/load-run.mjs L10
```

PowerShell: `$env:RPS = '2000'; node scripts/load-run.mjs L10`. Needs Docker; port 8080 must be free (stop the demo with
`docker compose down` first; start it again afterwards with `node scripts/start.mjs`). The run takes 3–5 minutes.
Afterwards: `docker compose -f docker-compose.yml -f docker-compose.load.yml --profile k6 down`.

## 4. Results

Machine: one laptop runs everything (k6, nginx, 2 api, 2 worker, Postgres, Redis); numbers are for comparing runs, not a
production capacity.

| | 500 /s, before the nginx fix | **500 /s** | **2,000 /s** |
|---|---|---|---|
| Users created | 24,000 | 24,000 | 96,000 |
| Rate reached | 500 /s | 356 /s | 586 /s |
| Requests sent | 44,991 | 32,019 | 52,792 |
| Requests not started (k6 busy) | 3,728 | 16,358 | 95,090 |
| Failed requests (k6) | 75.2% | 68.2% | 89.1% |
| Server errors other than 503 | 12,117 (nginx 500) | **0** | 2,544 (nginx 502, 60 s timeout) |
| Response time p95 | 10.2 s | 10.3 s | 60.0 s (timeout) |
| Sign-ups stored | not counted | not counted | 3,788 (500 confirmed, 3,288 waitlisted) in about 100 s |
| Data checks | 0 violations, 0 mismatches | **0 violations, 0 mismatches** | **0 violations, 0 mismatches** |
| Verdict | FAIL | FAIL (throughput) | FAIL (throughput) |

## 5. Findings

1. **nginx ran out of connections (fixed).** The nginx image allows 1,024 connections per worker; each proxied request
   holds two (client and api). Under load nginx logged `worker_connections are not enough` and answered **500**.
   `web/Dockerfile` now sets `worker_connections 8192` and `worker_rlimit_nofile 20000` (the build fails if the change
   does not apply). The re-run at 500 /s had **0** such errors.
2. **One event is the ceiling.** Every sign-up to an event goes through two guards that keep it correct: a per-event queue
   in each API process (8 at a time, wait at most `ADMISSION_WAIT_MS` = 10 s) and the event row lock in Postgres
   (`SELECT ... FOR UPDATE`, wait at most `LOCK_TIMEOUT_MS` = 5 s). When a guard waits too long the API answers
   **503 `BUSY_RETRY`** on purpose, and the client retries. The run did not split the 503s by guard.
   - In one burst (L1: 2,000 sign-ups in 16.5 s) one event stored about **120 sign-ups per second**.
   - Under a constant 2,000 /s the queue never empties: most requests time out and only about **37 sign-ups per second**
     were stored. Work that waits and then times out is wasted, so overload lowers the throughput.
3. **The data stays correct under overload.** In every run: no overbooking, no person with two spots, no gap in the
   waitlist, cache equal to the database. The system refuses work instead of corrupting it.
4. **Not measured:** the same rate spread over many events (each event has its own lock and queue, so they don't block
   each other), and reads only. Both should go much higher.

## 6. What it means

- **Can it handle 2,000 requests per second?** Not when they are all sign-ups to one event. It stays correct and
  answers "busy, retry" for what it cannot take.
- **Why:** the guarantee "never more confirmed than seats" is enforced by one lock per event, so sign-ups to one event
  are processed one at a time. That is the price of correctness on a hot event.
- **How to raise the limit (none built; each is a design change):**
  1. a **waiting room**: put sign-ups for a hot event in a queue (Redis or a job queue) and tell the user "you're in the
     queue", then process them in order;
  2. **fail fast**: a much shorter lock / admission wait (or `NOWAIT`), so the queue does not grow and clients retry later;
  3. **batch**: process many sign-ups for one event in one transaction;
  4. **split the counter**: spread the capacity over several counter rows so several sign-ups can run at once.

## 7. Files

| File | What |
|---|---|
| `load/l10-rate.js` | k6 script: constant arrival rate, 80 / 20 mix, thresholds |
| `api/src/load/plan.ts` (`L10`, `l10Settings`, `l10Users`) | users and event the setup creates; reads `RPS` and `DURATION` |
| `scripts/load-run.mjs` (`L10`) | runs it: 5 k6 containers, profile `stress`, then the data checks |
| `api/src/shared/web/rate-limit/profiles.ts`, `web/docker-entrypoint.d/10-limits.envsh` | profile `stress` |
| `web/Dockerfile` | nginx `worker_connections 8192` |
| Tests | `api/src/load/plan.spec.ts` (defaults, `RPS` / `DURATION`, bad values), `api/src/config.spec.ts` (`stress` refused in production), `scripts/load-run.test.mjs` |
