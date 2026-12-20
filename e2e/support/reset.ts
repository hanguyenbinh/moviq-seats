import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const compose = ['compose', '-f', join(root, 'docker-compose.yml'), '-f', join(root, 'docker-compose.e2e.yml')];

function docker(args: string[]): void {
  execFileSync('docker', [...compose, ...args], { stdio: 'inherit', cwd: root });
}

async function waitForHealth(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://localhost:8080/api/health');
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('api did not become healthy');
}

/** Stops api and worker, resets the DB to the seed, flushes Redis, starts them again (T004). */
export async function resetStack(): Promise<void> {
  docker(['stop', 'api', 'worker']);
  docker(['run', '--rm', 'migrate', 'node', 'dist/migrate.js', '--reset']);
  docker(['exec', '-T', 'redis', 'redis-cli', 'FLUSHDB']);
  docker(['start', 'api', 'worker']);
  await waitForHealth();
}
