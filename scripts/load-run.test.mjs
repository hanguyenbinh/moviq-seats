// node --test scripts/load-run.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeShards, SCENARIOS } from './load-run.mjs';

const shard = (count, rate, p95, failedPass, failedFail, ok) => ({
  metrics: {
    http_reqs: { type: 'counter', values: { count, rate }, thresholds: {} },
    http_req_duration: { type: 'trend', values: { avg: 1, min: 1, med: 1, max: p95 + 5, 'p(90)': p95 - 1, 'p(95)': p95, 'p(99)': p95 + 1 }, thresholds: { 'p(95)<300': ok } },
    http_req_failed: { type: 'rate', values: { rate: failedPass / (failedPass + failedFail), passes: failedPass, fails: failedFail }, thresholds: {} },
  },
});

test('mergeShards: counts and rates add up, percentiles are the worst shard, thresholds are AND-ed', () => {
  const m = mergeShards([shard(100, 10, 50, 1, 99, true), shard(300, 30, 120, 3, 297, false)]);
  assert.deepEqual(m.http_reqs.values, { count: 400, rate: 40 });
  assert.equal(m.http_req_duration.values['p(95)'], 120);
  assert.equal(m.http_req_duration.values.min, 1);
  assert.equal(m.http_req_duration.thresholds['p(95)<300'], false);
  assert.deepEqual(m.http_req_failed.values, { rate: 0.01, passes: 4, fails: 396 });
});

test('every scenario names a script and a source-IP count the compose file can serve (5 k6 services)', () => {
  assert.deepEqual(Object.keys(SCENARIOS), ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L8', 'L9', 'L10']);
  for (const s of Object.values(SCENARIOS)) assert.ok(s.shards >= 1 && s.shards <= 5 && s.script.endsWith('.js'));
  assert.equal(SCENARIOS.L6.shards, 5);
  assert.equal(SCENARIOS.L6.profile, 'limits');
  assert.equal(SCENARIOS.L10.profile, 'stress');
  assert.equal(SCENARIOS.L10.shards, 5);
});

// C12: a run passes only with a summary from every shard and, for L8, a soak verdict.
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearSamples, runVerdict } from './load-run.mjs';

const summary = { metrics: {} };
const base = (o = {}) => ({ k6ExitCodes: [0], summaries: [summary], checksOk: true, soak: null, ...o });

test('runVerdict: a clean run passes', () => {
  assert.equal(runVerdict(SCENARIOS.L1, base({ k6ExitCodes: [0, 0], summaries: [summary, summary] })).ok, true);
});

test('runVerdict: a k6 shard that exits 0 without SUMMARY_JSON fails the run', () => {
  const v = runVerdict(SCENARIOS.L1, base({ k6ExitCodes: [0, 0], summaries: [summary, null] }));
  assert.equal(v.ok, false);
  assert.equal(v.k6Failed, true);
  assert.match(v.reasons.join(' '), /summary/i);
});

test('runVerdict: L8 without a soak verdict fails (sampler wrote nothing)', () => {
  const v = runVerdict(SCENARIOS.L8, base({ soak: null }));
  assert.equal(v.ok, false);
  assert.match(v.reasons.join(' '), /soak/i);
});

test('runVerdict: L8 passes with an ok soak and fails with a failing soak', () => {
  assert.equal(runVerdict(SCENARIOS.L8, base({ soak: { ok: true } })).ok, true);
  assert.equal(runVerdict(SCENARIOS.L8, base({ soak: { ok: false } })).ok, false);
});

test('runVerdict: a scenario without a sampler does not need a soak verdict; threshold exit 99 fails thresholdsOk only', () => {
  assert.equal(runVerdict(SCENARIOS.L2, base()).ok, true);
  const v = runVerdict(SCENARIOS.L2, base({ k6ExitCodes: [99] }));
  assert.equal(v.ok, false);
  assert.equal(v.thresholdsOk, false);
  assert.equal(v.k6Failed, false);
});

test('clearSamples: removes a stale samples file of an earlier run; a missing file is fine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'load-run-'));
  const f = join(dir, 'L8-samples.json');
  writeFileSync(f, '[]');
  clearSamples(f);
  assert.equal(existsSync(f), false);
  clearSamples(f);
  rmSync(dir, { recursive: true, force: true });
});
