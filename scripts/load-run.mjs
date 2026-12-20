// Drives one k6 scenario end to end (R§18; T141):
//   node scripts/load-run.mjs <L1|L2|L3|L4|L5|L6|L8|L9|L10>      (L6: LOAD_PROFILE=limits node scripts/load-run.mjs L6)
//   L10 fixed rate: RPS=2000 DURATION=60s node scripts/load-run.mjs L10   (defaults 500 /s, 60 s; profile stress)
// stop api / worker / web -> setup (DB reset, Redis FLUSHDB, events, users, tokens to the load-data volume) -> start
// -> wait for /api/health -> k6 (one container per source IP) -> drain -> check-invariants, check-cache, scenario checks.
// Exit code 0 only when k6 thresholds and every check pass. Raw results: load/results/<scenario>.json.
// Optional knobs (exported env): RAMP, HOLD (L3, L9), DURATION (L5, L8, L9, L10), ADMIN_OPS (L9), RPS (L10), SKIP_BUILD=1.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['-f', 'docker-compose.yml', '-f', 'docker-compose.load.yml'];
const K6_SERVICES = ['k6', 'k6-ip1', 'k6-ip2', 'k6-ip3', 'k6-ip4'];
const HEALTH_URL = 'http://localhost:8080/api/health';
// The pool ceilings: api and worker run the same AppModule, each with a write pool of 20 and a read pool of 10
// (config.ts writePoolSize / readPoolSize), 2 api + 2 worker replicas = 4 x 30 (max_connections is 150 in docker-compose.yml).
export const CONNECTION_BUDGET = 120;

export const SCENARIOS = {
  L1: { script: 'l1-hot-event.js', shards: 2, checks: ['check-l1'] },
  L2: { script: 'l2-cancel-storm.js', shards: 1, checks: ['check-l2'] },
  L3: { script: 'l3-mixed.js', shards: 4, checks: ['check-lag'] },
  L4: { script: 'l4-retry-storm.js', shards: 2, checks: ['check-l4'] },
  L5: { script: 'l5-polling.js', shards: 4, checks: [] },
  L6: { script: 'l6-login-burst.js', shards: 5, checks: [], profile: 'limits' },
  L8: { script: 'l8-soak.js', shards: 1, checks: [], sampler: true },
  L9: { script: 'l9-mixed-admin.js', shards: 4, checks: [] },
  L10: { script: 'l10-rate.js', shards: 5, checks: [], profile: 'stress' },
};

/** Merges the per-container summaries (one source IP each) into one row: sums for counts and rates, worst shard for percentiles. */
export function mergeShards(summaries) {
  const names = [...new Set(summaries.flatMap((s) => Object.keys(s.metrics)))];
  const out = {};
  for (const name of names) {
    const parts = summaries.map((s) => s.metrics[name]).filter(Boolean);
    const type = parts[0].type;
    const v = (k) => parts.map((p) => p.values[k]).filter((x) => typeof x === 'number');
    const sum = (k) => v(k).reduce((a, b) => a + b, 0);
    const max = (k) => (v(k).length ? Math.max(...v(k)) : undefined);
    const merged = { type, thresholds: {} };
    if (type === 'counter') merged.values = { count: sum('count'), rate: sum('rate') };
    else if (type === 'rate') {
      const passes = sum('passes');
      const fails = sum('fails');
      merged.values = { rate: passes + fails ? passes / (passes + fails) : 0, passes, fails };
    } else if (type === 'trend') {
      merged.values = {};
      for (const k of ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)']) merged.values[k] = k === 'min' ? Math.min(...v(k)) : max(k);
    } else merged.values = { value: max('value') };
    for (const p of parts) for (const [expr, ok] of Object.entries(p.thresholds)) merged.thresholds[expr] = (merged.thresholds[expr] ?? true) && ok;
    out[name] = merged;
  }
  return out;
}

/** A samples file left by an earlier run must not be judged as this run's soak. */
export function clearSamples(file) {
  rmSync(file, { force: true });
}

/**
 * The PASS / FAIL of one run (pure). k6ExitCodes: one per shard (0 ok, 99 thresholds crossed, other = failed run);
 * summaries: the parsed SUMMARY_JSON per shard (null = none); soak: the evaluate() result or null.
 * A shard without a summary fails the run whatever its exit code; a scenario with a sampler (L8) needs a soak verdict.
 */
export function runVerdict(sc, { k6ExitCodes, summaries, checksOk, soak }) {
  const reasons = [];
  const thresholdsOk = k6ExitCodes.every((c) => c === 0);
  let k6Failed = k6ExitCodes.some((c) => c !== 0 && c !== 99);
  if (k6Failed) reasons.push('a k6 shard failed (exit code other than 0 / 99)');
  const missing = summaries.map((s, i) => (s ? null : i)).filter((i) => i !== null);
  if (missing.length || summaries.length !== k6ExitCodes.length) {
    k6Failed = true;
    reasons.push(`no SUMMARY_JSON from k6 shard(s) ${missing.join(', ') || '?'}`);
  }
  if (!thresholdsOk && !k6Failed) reasons.push('k6 thresholds crossed');
  if (!checksOk) reasons.push('a post-run check failed');
  if (sc.sampler && !soak) reasons.push('no soak verdict (the sampler wrote no samples file)');
  else if (soak && !soak.ok) reasons.push('soak verdict failed');
  const ok = thresholdsOk && !k6Failed && checksOk && (sc.sampler ? Boolean(soak?.ok) : soak ? soak.ok : true);
  return { ok, thresholdsOk, k6Failed, reasons };
}

function run(cmd, args, { capture = true, env = {}, stdin = 'ignore' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: [stdin, 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (!capture) child.stderr.pipe(process.stderr);
  });
}
const compose = (args, opts) => run('docker', ['compose', ...FILES, ...args], opts);

async function must(label, promise) {
  const r = await promise;
  if (r.code !== 0) {
    console.error(`${label} failed (exit ${r.code})\n${r.stdout.slice(-2000)}\n${r.stderr.slice(-3000)}`);
    process.exit(2);
  }
  return r;
}

async function waitHealthy(timeoutMs = 180_000) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(HEALTH_URL);
      if (res.status === 200) return Date.now() - start;
    } catch {
      /* not up yet */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`${HEALTH_URL} not healthy after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function parseSummary(stdout) {
  const line = stdout.split('\n').find((l) => l.startsWith('SUMMARY_JSON '));
  return line ? JSON.parse(line.slice('SUMMARY_JSON '.length)) : null;
}

async function main() {
  const name = process.argv[2];
  const sc = SCENARIOS[name];
  if (!sc) {
    console.error(`usage: node scripts/load-run.mjs <${Object.keys(SCENARIOS).join('|')}>`);
    process.exit(64);
  }
  // L10 needs its own profile; it is the default for L10 only (L6 still asks for LOAD_PROFILE=limits explicitly).
  const profile = process.env.LOAD_PROFILE ?? (name === 'L10' ? 'stress' : 'load');
  process.env.LOAD_PROFILE = profile; // docker-compose.load.yml reads it
  if (sc.profile && profile !== sc.profile) {
    console.error(`${name} needs LOAD_PROFILE=${sc.profile} (R§18); got "${profile}"`);
    process.exit(64);
  }
  const result = { scenario: name, profile, startedAt: new Date().toISOString(), shards: sc.shards };
  const t0 = Date.now();

  if (!process.env.SKIP_BUILD) await must('build', compose(['build', 'api', 'web']));
  await must('stop', compose(['stop', 'api', 'worker', 'web']));
  await must('db + redis up', compose(['up', '-d', '--wait', 'db', 'redis']));
  const knobs = ['RAMP', 'HOLD', 'DURATION', 'ADMIN_OPS', 'RPS'].filter((k) => process.env[k]).flatMap((k) => ['-e', `${k}=${process.env[k]}`]);
  const setup = await must('setup', compose(['run', '--rm', '--no-deps', '-T', ...knobs, 'api', 'node', 'dist/load/setup.js', name]));
  result.setup = setup.stdout.trim();
  console.log(result.setup);
  await must('start', compose(['up', '-d', '--wait', 'api', 'worker', 'web']));
  result.healthyAfterMs = await waitHealthy();
  await new Promise((r) => setTimeout(r, 3000));

  let sampler;
  const samplesFile = join(ROOT, 'load', 'results', `${name}-samples.json`);
  mkdirSync(join(ROOT, 'load', 'results'), { recursive: true });
  clearSamples(samplesFile);
  if (sc.sampler) {
    sampler = spawn('node', ['load/sample-stats.mjs', '--out', samplesFile, '--interval-s', process.env.SAMPLE_INTERVAL_S ?? '60'], { cwd: ROOT, stdio: 'inherit' });
  }

  const passEnv = knobs;
  console.log(`k6 ${sc.script}: ${sc.shards} container(s) ...`);
  const k6Start = Date.now();
  const runs = Array.from({ length: sc.shards }, (_, i) =>
    compose(['--profile', 'k6', 'run', '--rm', '--no-deps', '-T', '-e', `SHARD=${i}`, '-e', `SHARDS=${sc.shards}`, ...passEnv, K6_SERVICES[i], 'run', `/load/${sc.script}`]),
  );
  const done = await Promise.all(runs);
  result.k6WallMs = Date.now() - k6Start;
  result.k6ExitCodes = done.map((d) => d.code);
  const summaries = done.map((d) => parseSummary(d.stdout));
  if (summaries.some((s) => !s)) {
    done.forEach((d, i) => !summaries[i] && console.error(`k6 shard ${i} gave no summary (exit ${d.code})\n${d.stdout.slice(-1500)}\n${d.stderr.slice(-2500)}`));
  }
  result.shardSummaries = summaries.filter(Boolean);
  result.merged = result.shardSummaries.length ? mergeShards(result.shardSummaries) : null;
  // k6 exit 99 = thresholds crossed; anything else non-zero is a failed run

  if (sampler) {
    sampler.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 2000));
  }

  const checkRuns = [['drain', 'dist/load/drain.js'], ['check-invariants', 'dist/load/check-invariants.js'], ['check-cache', 'dist/load/check-cache.js'], ...sc.checks.map((c) => [c, `dist/load/${c}.js`])];
  result.checks = {};
  for (const [label, file] of checkRuns) {
    const r = await compose(['run', '--rm', '--no-deps', '-T', 'api', 'node', file]);
    result.checks[label] = { exitCode: r.code, output: r.stdout.trim().split('\n').slice(-30).join('\n') + (r.code && r.stderr ? '\n' + r.stderr.slice(-800) : '') };
    console.log(`${label}: exit ${r.code}\n${result.checks[label].output.split('\n').slice(-6).join('\n')}`);
  }
  result.checksOk = Object.values(result.checks).every((c) => c.exitCode === 0);

  if (sc.sampler && existsSync(samplesFile)) {
    const { evaluate } = await import(pathToFileURL(join(ROOT, 'load', 'sample-stats.mjs')).href);
    const samples = JSON.parse(readFileSync(samplesFile, 'utf8'));
    result.soak = evaluate(samples, { budget: CONNECTION_BUDGET });
    console.log('soak:', JSON.stringify(result.soak));
  }

  const v = runVerdict(sc, { k6ExitCodes: result.k6ExitCodes, summaries, checksOk: result.checksOk, soak: result.soak ?? null });
  result.thresholdsOk = v.thresholdsOk;
  result.k6Failed = v.k6Failed;
  result.failReasons = v.reasons;
  const ok = v.ok;
  result.finishedAt = new Date().toISOString();
  result.totalMs = Date.now() - t0;
  writeFileSync(join(ROOT, 'load', 'results', `${name}.json`), JSON.stringify(result, null, 2));
  printTable(result);
  console.log(ok ? `${name}: PASS` : `${name}: FAIL`);
  process.exit(ok ? 0 : 1);
}

function printTable(r) {
  if (!r.merged) return;
  const m = r.merged;
  const f = (x, d = 1) => (typeof x === 'number' ? x.toFixed(d) : 'n/a');
  const dur = m.http_req_duration?.values;
  console.log(`requests ${m.http_reqs?.values.count} (${f(m.http_reqs?.values.rate)} /s), http_req_duration p95 ${f(dur?.['p(95)'])} ms p99 ${f(dur?.['p(99)'])} ms, http_req_failed ${f((m.http_req_failed?.values.rate ?? 0) * 100, 2)} %, bad_5xx ${m.bad_5xx?.values.count ?? 0}`);
  for (const [metric, v] of Object.entries(m)) for (const [expr, ok] of Object.entries(v.thresholds)) console.log(`threshold ${metric} ${expr}: ${ok ? 'ok' : 'FAILED'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}
