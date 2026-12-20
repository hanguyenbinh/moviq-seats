# Quickstart / validation guide: Seats (001-seats-app)

## Prerequisites
Docker Desktop (Compose v2) and port 8080 free. Node 22 only to run tests from the host (they use
`docker-compose.test.yml`, which publishes db on 5433 and redis on 6380).

## Run
```
cp .env.example .env
docker compose up --build
```
The secrets in `.env.example` are placeholders for this local demo only.
Expected order: `db`, `redis` healthy → `migrate` (migrations + seed) exits 0 → `api` ×2, `worker` ×2 → `web`
(nginx) once `api` is healthy. Open http://localhost:8080. Only nginx publishes a port.
Seed (dates relative to the time of seeding; test passwords in README): `admin@seats.test` (ADMIN),
`organizer@seats.test`, `alice@`, `bob@`, `carol@`, `dave@`, `erin@` (all `@seats.test`).
- "Intro to TypeScript" (in 7 days, capacity 3): alice, bob, dave CONFIRMED; erin WAITLISTED #1.
- "Product Demo Night" (in 14 days, capacity 20): empty.
- "Morning Standup" (started 1 hour ago, capacity 10): alice CONFIRMED.
Reset to the seed: `docker compose down -v`, then `docker compose up --build`.

## Manual checks (expected outcomes, on a fresh seed)
1. Home lists "Intro to TypeScript" (0 seats left, 1 on the waitlist) and "Product Demo Night"; "Morning Standup" is
   not listed (started).
2. Log in as carol → sign up to "Intro to TypeScript" → "Waitlist #2"; the bell shows a notification.
3. Log in as alice → cancel "Intro to TypeScript" → erin becomes Confirmed; carol becomes #1; erin's bell shows
   "promoted".
4. Switch the language to Tiếng Việt → texts and dates change; open `/events/<Morning Standup id>` as alice → Cancel
   shows "Sự kiện đã bắt đầu" (EVENT_STARTED).
5. Log in as admin → Events → "Intro to TypeScript" → capacity 3 → 5 → carol is promoted; Audit shows the change.
6. Admin → Users → role USER, search "bob" → disable → bob's next request logs him out.
7. Admin: open the same event edit form in two tabs, save both → the second shows "Changed by someone else".

## Automated (from the host)
```
docker compose -f docker-compose.test.yml up -d --wait
(cd api && npm run test:cov)
(cd web && npm run test:cov)
docker compose -f docker-compose.test.yml down
docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build --wait
(cd e2e && E2E_LANG=en npx playwright test)
(cd e2e && E2E_LANG=vi npx playwright test)
docker compose -f docker-compose.yml -f docker-compose.e2e.yml down -v
node scripts/smoke.mjs
```
Run from the repo root (each `cd` is in a subshell). Expected: all green; merged api coverage (unit + int) ≥ 95% lines and branches; web ≥ 95%; e2e green in `en` and `vi`.
Load tests: `docs/LOAD_TEST.md` (commands per scenario; each starts from a fresh DB; after each run
`node dist/load/check-invariants.js` reports 0 violations and `check-cache` reports 0 mismatches).

## Contract and model
API: `contracts/api.md`. Data: `data-model.md`. Design: `research.md`.
