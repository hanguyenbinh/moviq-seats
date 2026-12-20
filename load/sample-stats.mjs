// L8 sampler (R§18). Once a minute it reads, for every api / worker container of the load stack, the cgroup
// `memory.stat` line `anon`, and the number of client connections to Postgres. No SQL: the connection count is the
// number of ESTABLISHED sockets on the db container's port 5432 (/proc/net/tcp, tcp6), which is what
// pg_stat_activity shows as client backends (R§20: no SQL strings anywhere).
//
//   node load/sample-stats.mjs --out <file.json> [--interval-s 60] [--project seats-load]
// Runs until SIGINT / SIGTERM, rewriting <file.json> after every sample.
// `evaluate(samples, opts)` is the L8 verdict: anon growth < 10 % from minute 5 to the end, connections <= budget.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PG_PORT_HEX = ':1538'; // 5432

/** `anon` bytes from the text of a cgroup v2 memory.stat; null when the line is missing. */
export function parseAnon(memoryStat) {
  const m = /^anon (\d+)$/m.exec(memoryStat);
  return m ? Number(m[1]) : null;
}

/** ESTABLISHED (state 01) sockets whose local port is 5432, from the text of /proc/net/tcp and /proc/net/tcp6. */
export function countPgConnections(procNetTcp) {
  let n = 0;
  for (const line of procNetTcp.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length > 3 && cols[1].toUpperCase().endsWith(PG_PORT_HEX) && cols[3] === '01') n++;
  }
  return n;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * samples: [{ minute, anon: { <container>: bytes }, connections }]. The baseline of a container is the mean of its
 * samples at minutes [baselineMinute - 1, baselineMinute + 1]; the end value is the mean of the last 3 samples.
 * Pass: every container grows < maxGrowth (default 10 %) and no sample exceeds the connection budget.
 */
export function evaluate(samples, { budget, baselineMinute = 5, maxGrowth = 0.1 } = {}) {
  const containers = [...new Set(samples.flatMap((s) => Object.keys(s.anon)))].sort();
  const lastMinute = samples.length ? samples[samples.length - 1].minute : 0;
  const perContainer = containers.map((name) => {
    const series = samples.filter((s) => s.anon[name] != null);
    const base = series.filter((s) => Math.abs(s.minute - baselineMinute) <= 1).map((s) => s.anon[name]);
    const tail = series.slice(-3).map((s) => s.anon[name]);
    if (!base.length || !tail.length) return { container: name, baseline: null, end: null, growth: null, ok: false, reason: 'no samples around minute ' + baselineMinute };
    const baseline = mean(base);
    const end = mean(tail);
    const growth = (end - baseline) / baseline;
    return { container: name, baseline: Math.round(baseline), end: Math.round(end), growth, ok: growth < maxGrowth };
  });
  const maxConnections = samples.reduce((m, s) => Math.max(m, s.connections ?? 0), 0);
  return {
    lastMinute,
    containers: perContainer,
    maxConnections,
    budget,
    connectionsOk: budget === undefined ? null : maxConnections <= budget,
    ok: perContainer.length > 0 && perContainer.every((c) => c.ok) && (budget === undefined || maxConnections <= budget),
  };
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function containersOf(project, service) {
  return docker('ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${service}`)
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function sampleOnce(project) {
  const anon = {};
  for (const service of ['api', 'worker']) {
    for (const id of containersOf(project, service)) {
      const name = docker('inspect', '-f', '{{.Name}}', id).trim().replace(/^\//, '');
      anon[name] = parseAnon(docker('exec', id, 'cat', '/sys/fs/cgroup/memory.stat'));
    }
  }
  let connections = null;
  const [db] = containersOf(project, 'db');
  if (db) connections = countPgConnections(docker('exec', db, 'sh', '-c', 'cat /proc/net/tcp /proc/net/tcp6'));
  return { anon, connections };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = arg('out');
  if (!out) throw new Error('--out <file.json> is required');
  const intervalS = Number(arg('interval-s', '60'));
  const project = arg('project', 'seats-load');
  const startedAt = Date.now();
  const samples = [];
  const take = () => {
    try {
      samples.push({ minute: Math.round(((Date.now() - startedAt) / 60000) * 100) / 100, ...sampleOnce(project) });
      writeFileSync(out, JSON.stringify(samples));
    } catch (e) {
      console.error('sample failed:', e.message);
    }
  };
  take();
  const timer = setInterval(take, intervalS * 1000);
  const stop = () => {
    clearInterval(timer);
    take();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
