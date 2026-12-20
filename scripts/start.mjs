#!/usr/bin/env node
// One-command local start (docs/RUNBOOK.md): checks Docker, builds and starts the whole compose stack in the
// background, waits until the API is healthy and the seeded data is visible, then prints the URL and the demo accounts.
// Keeps existing data. `--reset` first runs `docker compose down -v` (wipes the local database, the seed runs again).
// Works on Windows, macOS and Linux (no shell).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = 'http://localhost:8080'; // docker-compose.yml: web ports ['127.0.0.1:8080:80']
const SEEDED_EVENT_TITLE = 'Intro to TypeScript'; // api/src/seed.ts
const WAIT_MS = 10 * 60 * 1000; // first build on a slow machine; later starts take seconds
const POLL_MS = 2000;
const reset = process.argv.includes('--reset');

const started = Date.now();
const seconds = () => ((Date.now() - started) / 1000).toFixed(1);
const log = (msg) => console.log(`[start ${seconds().padStart(6)}s] ${msg}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(msg, hints = []) {
  console.error(`\n[start] FAILED: ${msg}`);
  for (const h of hints) console.error(`  - ${h}`);
  process.exit(1);
}

function run(args, { quiet = false } = {}) {
  if (!quiet) log(`docker ${args.join(' ')}`);
  return spawnSync('docker', args, { cwd: ROOT, shell: false, stdio: quiet ? 'pipe' : 'inherit' });
}

// 1. Docker present and running.
const info = run(['info', '--format', '{{.ServerVersion}}'], { quiet: true });
if (info.error) fail('the docker command was not found.', ['Install Docker Desktop (or Docker Engine + Compose v2).']);
if (info.status !== 0) fail('Docker is installed but not running.', ['Start Docker Desktop and wait until it says "running".']);
const composeVersion = run(['compose', 'version', '--short'], { quiet: true });
if (composeVersion.status !== 0) fail('Docker Compose v2 is missing.', ['Update Docker Desktop, or install the compose plugin.']);
log(`Docker ${String(info.stdout).trim()}, Compose ${String(composeVersion.stdout).trim()}`);

// 2. Optional reset, then build and start in the background.
if (reset) {
  log('--reset: removing containers and the database volume');
  if (run(['compose', 'down', '-v']).status !== 0) fail('docker compose down -v failed.');
}
const up = run(['compose', 'up', '-d', '--build']);
if (up.status !== 0) {
  fail('docker compose up failed (see the output above).', [
    'Port 8080 in use? Stop the other program, or run: docker compose down',
    'Then run this command again. Logs: docker compose logs migrate api',
  ]);
}

// 3. Wait for health and the seed.
async function get(path) {
  try {
    const res = await fetch(`${BASE_URL}${path}`, { signal: AbortSignal.timeout(5000) });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    return { status: res.status, json };
  } catch {
    return null;
  }
}

async function waitFor(what, check) {
  log(`waiting for ${what}`);
  while (Date.now() - started < WAIT_MS) {
    if (await check()) return log(`${what}: ok`);
    await sleep(POLL_MS);
  }
  fail(`${what} not ready after ${WAIT_MS / 60000} minutes.`, [
    'See: docker compose ps   and   docker compose logs migrate api web',
  ]);
}

await waitFor('GET /api/health = 200', async () => (await get('/api/health'))?.status === 200);
await waitFor('seeded events in GET /api/events', async () => {
  const res = await get('/api/events');
  return res?.status === 200 && Array.isArray(res.json?.items) && res.json.items.some((e) => e.title === SEEDED_EVENT_TITLE);
});

// 4. Print how to use it. The password is the sample in .env.example; a local .env may override it.
let password = '(see SEED_PASSWORD in .env.example)';
try {
  const line = readFileSync(join(ROOT, '.env.example'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('SEED_PASSWORD='));
  if (line) password = line.slice('SEED_PASSWORD='.length);
} catch {
  /* keep the hint */
}

console.log(`
Seats is running (ready in ${seconds()}s).

  App:     ${BASE_URL}
  API:     ${BASE_URL}/api   (health: ${BASE_URL}/api/health)

  Accounts (password for all: ${password}, unless SEED_PASSWORD is set in a local .env):
    admin@seats.test       admin console at ${BASE_URL}/admin
    organizer@seats.test   organizer of the seeded events
    alice@seats.test, bob@seats.test, carol@seats.test, dave@seats.test, erin@seats.test

  Stop:    docker compose down
  Reset:   node scripts/start.mjs --reset   (wipes local data, seeds again)
  Logs:    docker compose logs -f api worker
`);
