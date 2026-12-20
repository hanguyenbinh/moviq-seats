# Coverage gate

Gate: 95% lines, branches, functions and statements for the web (`web/vite.config.ts`). For the api (unit + int
projects merged in one Jest run, `api/jest.config.ts`): 95% lines, functions and statements, and **88.5% branches**.
A run below the gate fails.

Why the api branch gate is lower: ts-jest with `isolatedModules: true` emits a `typeof X === "undefined" ? Object : X`
ternary for every decorated constructor parameter and handler type. Their `Object` side never runs. On 2026-12-20,
after the admin controllers (Phase 9): 1626/1833 = 88.70% of all branches, while source branches (metadata left out)
were 1168/1179 = 99.07%. The gate was 89 (user, 2026-12-19, `docs/review/2026-12-19-test-coverage.md`) and became
88.5 (user, 2026-12-20: "Lower gate to 88.5"). Rejected: stripping return types to cut metadata branches (moves the
number only); `isolatedModules: false` (slower runs, type-checks every test).

## Excluded from the api numbers

| Path | Why it is excluded | What checks it instead |
|---|---|---|
| `api/src/main.ts` | process bootstrap: builds the Nest app with `configureApp()` and listens | every int spec builds the same app through `configureApp()` (`api/test/support/create-test-app.ts`); e2e boots `main.ts` |
| `api/src/worker.ts` | process bootstrap of the relay, consumers and scheduler | int specs run the same relay, consumers and scheduler in-process; e2e boots `worker.ts` |
| `api/src/migrate.ts` | process bootstrap of the migration runner and seed | `api/test/int/migrations.int-spec.ts` runs the same runner; e2e and the compose stack run `migrate.ts` |
| `api/src/healthcheck.ts` | Docker `HEALTHCHECK` script | the compose stack (api must be healthy before web starts) and `scripts/smoke.mjs` |
| `api/src/load/**` | k6 setup and check CLI tools | the load runs (`docs/LOAD_TEST.md`) |

## Excluded from the web numbers

| Path | Why | What checks it instead |
|---|---|---|
| `web/src/main.tsx` | browser bootstrap (`createRoot`) | every page spec renders the same `App`; e2e loads `main.tsx` |
| `web/src/contracts-ts/**` | copied server enums, not web code | the api coverage run |
| `web/src/test/**` | test setup | — |
