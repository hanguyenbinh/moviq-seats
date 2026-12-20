#!/usr/bin/env node
// Smoke test of the one-command promise (SC-001, T146): fresh start of the compose stack, wait until the API is
// healthy and the seeded event is listed, print the elapsed time. Exit code 1 when it takes over 5 minutes or fails.
// Works on Windows, macOS and Linux (no shell). WARNING: `docker compose down -v` wipes the local database volume.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Published by the `web` service (nginx) in docker-compose.yml: ports ['127.0.0.1:8080:80']; the API is under /api.
const BASE_URL = 'http://localhost:8080';
const SEEDED_EVENT_TITLE = 'Intro to TypeScript'; // api/src/seed.ts
const LIMIT_MS = 5 * 60 * 1000; // SC-001
const POLL_MS = 2000;

const started = Date.now();
const elapsedMs = () => Date.now() - started;
const seconds = (ms) => (ms / 1000).toFixed(1);
const log = (msg) => console.log(`[smoke ${seconds(elapsedMs()).padStart(6)}s] ${msg}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(msg) {
  console.error(`[smoke] FAIL after ${seconds(elapsedMs())}s: ${msg}`);
  process.exit(1);
}

/** Runs `docker compose <args>` in the repo root; no shell, so arguments are never re-parsed. */
function compose(args) {
  const remaining = LIMIT_MS - elapsedMs();
  if (remaining <= 0) fail('over the 5 minute limit');
  log(`docker compose ${args.join(' ')}`);
  const result = spawnSync('docker', ['compose', ...args], {
    cwd: ROOT,
    shell: false,
    stdio: 'inherit',
    timeout: remaining,
  });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') fail(`docker compose ${args[0]} did not finish within the 5 minute limit`);
    fail(`cannot run docker (${result.error.message}); is Docker installed and running?`);
  }
  if (result.status !== 0) fail(`docker compose ${args.join(' ')} exited with ${result.status}`);
}

/** GET a path under BASE_URL; returns { status, json } or null when the connection fails. */
async function get(path) {
  try {
    const res = await fetch(`${BASE_URL}${path}`, { signal: AbortSignal.timeout(5000) });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* body is not JSON (for example an nginx error page) */
    }
    return { status: res.status, json };
  } catch {
    return null;
  }
}

/** Polls `check` until it returns true or the 5 minute limit is over. */
async function waitFor(what, check) {
  log(`waiting for ${what}`);
  while (elapsedMs() < LIMIT_MS) {
    if (await check()) {
      log(`${what}: ok`);
      return;
    }
    await sleep(POLL_MS);
  }
  fail(`${what} not ready within the 5 minute limit`);
}

const env = join(ROOT, '.env');
const envExample = join(ROOT, '.env.example');
if (!existsSync(env)) {
  copyFileSync(envExample, env);
  log('.env was missing: copied from .env.example');
}

compose(['down', '-v']); // fresh database, so the seed runs
compose(['up', '-d', '--build']);

await waitFor('GET /api/health = 200', async () => (await get('/api/health'))?.status === 200);
await waitFor(`seeded event "${SEEDED_EVENT_TITLE}" in GET /api/events`, async () => {
  const res = await get('/api/events');
  return res?.status === 200 && Array.isArray(res.json?.items) && res.json.items.some((e) => e.title === SEEDED_EVENT_TITLE);
});

const total = elapsedMs();
console.log(`[smoke] OK: stack up, health 200, seeded data visible in ${seconds(total)}s (limit ${seconds(LIMIT_MS)}s)`);
