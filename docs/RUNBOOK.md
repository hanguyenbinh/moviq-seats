# Seats — runbook: get the code, run it locally, review it

This guide takes you from nothing to the whole system running on your machine with one command, then shows how to try
it, review it, test it, stop it and fix common problems. What the system does: [SYSTEM.md](SYSTEM.md).

## 1. What you need

| Tool | Version | Needed for |
|---|---|---|
| Git | any recent | getting the code |
| Docker Desktop (Windows, macOS) or Docker Engine + Compose plugin (Linux) | Compose **2.24 or newer** (`docker compose version`) | running everything |
| Node.js | **22 or newer** (`node --version`) | the one-command start script and the tests; not needed if you use plain `docker compose` |

Free resources: port **8080** on your machine, about 4 GB of RAM for Docker, about 3 GB of disk for images.

Nothing else is installed on your machine: Postgres, Redis, the API and the web server all run in containers.

## 2. Get the code

```
git clone https://github.com/hanguyenbinh/moviq-seats.git
cd moviq-seats
```

No configuration is needed. `docker-compose.yml` reads `.env.example`, which holds demo values for local use only.
To change a value (for example the seed password), copy it to `.env` and edit it there; `.env` is read on top of
`.env.example` and is never committed.

## 3. Start everything — one command

```
node scripts/start.mjs
```

It does, in order:

1. Checks that Docker is installed and running, and that Compose v2 is present.
2. Builds the images and starts the stack in the background (`docker compose up -d --build`).
3. Waits until `GET http://localhost:8080/api/health` answers 200 and the seeded events are listed.
4. Prints the address, the demo accounts and the stop / reset / logs commands.

The first run builds the images and takes a few minutes (it waits up to 10). Later runs take seconds.

**Without Node.js**, the same in plain Docker (stays in the foreground and shows the logs; stop with Ctrl+C):

```
docker compose up --build
```

Then open http://localhost:8080 once the `web` container has started.

### What starts

```mermaid
flowchart LR
  db[(db: Postgres 16)] --> migrate[migrate: migrations, then seed, then exits]
  redis[(redis 7)] --> migrate
  migrate --> api[api x2]
  migrate --> worker[worker x2]
  api --> web[web: nginx on 127.0.0.1:8080]
```

`docker compose ps` should show `db`, `redis`, 2 × `api`, 2 × `worker` and `web` running, and `migrate` exited with
code 0. Only `web` is reachable from your machine, and only from `localhost`.

## 4. Use it

Open **http://localhost:8080**. The language switch is in the header (English / Tiếng Việt).

Demo accounts (all have the password from `SEED_PASSWORD` in `.env.example`: `Passw0rd!seats`):

| Email | Role | Use it for |
|---|---|---|
| `admin@seats.test` | ADMIN | the admin console at http://localhost:8080/admin |
| `organizer@seats.test` | USER | organizer of the three seeded events; sees their manage pages |
| `alice@seats.test`, `bob@seats.test`, `carol@seats.test`, `dave@seats.test`, `erin@seats.test` | USER | attendees |

Seeded events (dates are relative to when the seed ran):

| Event | When | Capacity | State |
|---|---|---|---|
| Intro to TypeScript | in 7 days | 3 | alice, bob, dave confirmed; erin waitlisted #1 (full) |
| Product Demo Night | in 14 days | 20 | empty |
| Morning Standup | started 1 hour ago | 10 | alice confirmed; not on the home page; shows that a started event refuses sign-up and cancel |

### A 5-minute walkthrough of the waitlist

1. Log in as **carol** → open "Intro to TypeScript" → **Sign up**. Result: *Waitlisted, #2*.
2. Log out, log in as **alice** → open the same event → **Cancel**. Result: alice is out; **erin is promoted** to
   Confirmed; carol moves to **#1**.
3. Log in as **erin** → the bell shows a "promoted" notification.
4. Log in as **organizer** → the event → **Manage**: attendees and waitlist with emails, and the promotion history
   (erin, because alice cancelled).
5. Log in as **admin** → Admin → Events → "Intro to TypeScript" → change capacity from 3 to 5. Result: carol is
   promoted at once; the audit log shows the change.
6. "Morning Standup" is not on the home page, because it has started. As **admin**, open Admin → Events with the
   status filter "Past" and click it; the id is in the address (`/admin/events/<id>`). Log in as **alice** and open
   `http://localhost:8080/events/<id>`: Cancel is refused with "This event has already started."

More scenarios: `specs/001-seats-app/quickstart.md`.

### The API directly

The API is under http://localhost:8080/api (contract: `specs/001-seats-app/contracts/api.md`). Example with curl
(Linux, macOS or Git Bash):

```
curl -s http://localhost:8080/api/health
TOKEN=$(curl -s -X POST http://localhost:8080/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"carol@seats.test","password":"Passw0rd!seats"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
curl -s http://localhost:8080/api/events -H "Authorization: Bearer $TOKEN"
```

Write routes (create event, sign up, cancel, admin writes) also need an `Idempotency-Key: <uuid>` header.

## 5. Stop, restart, reset

| Goal | Command | Data |
|---|---|---|
| Stop | `docker compose down` | kept |
| Start again | `node scripts/start.mjs` (or `docker compose up -d`) | kept |
| Back to the seed data | `node scripts/start.mjs --reset` | **wiped**, then seeded again |
| Remove everything, images too | `docker compose down -v --rmi local` | **wiped** |
| See logs | `docker compose logs -f api worker` (or `migrate`, `web`, `db`) | — |

The seed runs only when the user table is empty, so a changed `SEED_PASSWORD` needs a reset.

## 6. Review the code

Where to start reading:

| Topic | Where |
|---|---|
| Overview, decisions, trade-offs | `README.md`, [SYSTEM.md](SYSTEM.md) |
| Requirements and design | `specs/001-seats-app/spec.md`, `plan.md`, `research.md` (rules R§n), `data-model.md`, `contracts/api.md`, `tasks.md` |
| Business logic in Vietnamese | [SEATS_LOGIC.vi.md](SEATS_LOGIC.vi.md) |
| Seat allocation and promotion | `api/src/events/domain/` and `api/src/events/application/` (sign-up, cancel, free-seat service) |
| Locking rules | `api/src/shared/application/actor-check.ts`, `api/src/admin/application/events/event-batch.ts` |
| Idempotency | `api/src/shared/application/command-runner.ts` |
| Outbox, relay, consumers | `api/src/shared/infrastructure/outbox/`, `api/src/worker/` |
| Cache | `api/src/shared/infrastructure/cache/` |
| Migrations and seed | `api/src/shared/infrastructure/migrations/`, `api/src/seed.ts`, `api/src/migrate.ts` |
| Web app | `web/src/` (pages, `api/` client, `i18n/en` and `i18n/vi`) |
| Concurrency tests | `api/test/int/consistency.int-spec.ts` |
| Review and open decisions | `docs/review/2026-12-20-independent-review.md`, `docs/review/2026-12-20-decisions-for-review.md` |
| Load results | [LOAD_TEST.md](LOAD_TEST.md), [STRESS_TEST.md](STRESS_TEST.md), `load/results/` |

Useful while reviewing:

```
docker compose exec db psql -U seats -d seats        # look at the tables (read-only use, please)
docker compose exec redis redis-cli                  # look at cache keys
```

## 7. Run the tests

Install the dependencies once (from the repository root):

```
cd api && npm ci && cd ..
cd web && npm ci && cd ..
cd e2e && npm ci && npx playwright install chromium && cd ..
```

| Level | Commands | Needs |
|---|---|---|
| API unit | `cd api && npx jest --runInBand --selectProjects unit` | nothing else |
| API integration (real Postgres and Redis) | `docker compose -f docker-compose.test.yml up -d --wait` then `cd api && npx jest --runInBand --selectProjects int` then `docker compose -f docker-compose.test.yml down` | test stack on ports 5433 and 6380 |
| API coverage (gate: 95% lines, 88.5% branches) | test stack up, then `cd api && npm run test:cov` | test stack |
| Web (gate: 95%) | `cd web && npm run test:cov` | nothing else |
| Lint and types | `cd api && npm run lint && npx tsc --noEmit`; `cd web && npm run lint && npx tsc --noEmit` | nothing else |
| End to end (Playwright) | `docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build --wait`, then in `e2e/`: `E2E_LANG=en npx playwright test` and `E2E_LANG=vi npx playwright test`, then `docker compose -f docker-compose.yml -f docker-compose.e2e.yml down -v` | port 8080 free; **wipes local data** |
| Smoke (fresh start under 5 minutes) | `node scripts/smoke.mjs` | **wipes local data** |
| Load (k6 in Docker) | `node scripts/load-run.mjs L1` (scenarios L1–L9, see [LOAD_TEST.md](LOAD_TEST.md)); stress test at a fixed rate: `RPS=2000 node scripts/load-run.mjs L10` (default 500 /s, see [STRESS_TEST.md](STRESS_TEST.md)) | several minutes each |

Integration tests must run with `--runInBand` (one at a time): they share one database.

On Windows PowerShell, set variables like this: `$env:E2E_LANG='en'; npx playwright test`.

To **watch** the end-to-end tests in a real browser window: `npx playwright test --headed`, slowed down with
`E2E_SLOWMO=400` (milliseconds per action), for example `$env:E2E_SLOWMO='400'; npx playwright test --headed`.
`npx playwright show-report playwright-report/en` opens the last report.

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Docker is installed but not running` | Docker Desktop is closed | start Docker Desktop, wait until it is running, run again |
| `docker compose up failed` with "port is already allocated" | something else uses port 8080 | stop that program; or an old copy of this stack: `docker compose down` |
| `env_file` / `required` error from compose | Compose older than 2.24 | update Docker Desktop |
| `migrate` exited with a non-zero code | database not ready or a broken volume | `docker compose logs migrate`; then `node scripts/start.mjs --reset` |
| Health never turns 200 | `api` cannot reach `db` or `redis` | `docker compose ps` and `docker compose logs api`; Docker needs about 4 GB RAM |
| Login says the password is wrong | `SEED_PASSWORD` changed after the first start | `node scripts/start.mjs --reset` |
| 429 "Too many requests" | rate limits; behind Docker Desktop every browser shares one source IP | wait the seconds shown, or reset with `node scripts/start.mjs --reset` (clears Redis counters) |
| Scripts fail with `\r` errors on Linux or macOS | files checked out with Windows line endings | the repository forces LF (`.gitattributes`); clone again, or `git add --renormalize .` |
| Integration tests fail in many places at once | run in parallel | add `--runInBand` |

## 9. Security note for this local demo

The values in `.env.example` (JWT secret, HMAC secret, seed password, database password `seats`) are public demo
values. The API refuses to start with them when `NODE_ENV=production`. The stack publishes only
`127.0.0.1:8080`, so it is not reachable from other machines.
