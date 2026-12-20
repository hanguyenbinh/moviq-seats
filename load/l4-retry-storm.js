// L4 retry storm (R§18): 1,000 users send the same sign-up 3 times in parallel with one key.
// Two k6 containers (two source IPs): 3,000 requests from one IP would pass nginx's burst of 2,000 (R§11, profile load).
// Pass: 1 row per user (check-l4), replays marked: per user exactly one answer is the original, the other two carry
// Idempotent-Replayed: true, and every answer is 200 / 201.
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
import { events, group } from './lib/data.js';
import { requestBatch } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L4', 'users');
const hot = events('L4');
const replayedAnswers = new Counter('replayed_answers');
const originalAnswers = new Counter('original_answers');
const replayNotMarked = new Counter('replay_not_marked'); // users whose 3 answers are not 1 original + 2 replays

export const options = {
  scenarios: { storm: { executor: 'per-vu-iterations', vus: users.length, iterations: 1, maxDuration: '120s' } },
  summaryTrendStats: TREND_STATS,
  thresholds: { final_failed: ['count==0'], replay_not_marked: ['count==0'], e2e_ms: ['p(95)<20000'] },
};

export default function () {
  const u = users[exec.scenario.iterationInTest];
  const spec = {
    method: 'POST',
    path: '/events/' + hot[0].id + '/registrations',
    token: u.token,
    key: 'l4-' + u.id,
    name: 'signup',
    ok: [200, 201],
  };
  const out = requestBatch([spec, spec, spec]);
  const replays = out.filter(function (o) {
    return o.replayed;
  }).length;
  replayedAnswers.add(replays);
  originalAnswers.add(3 - replays);
  if (replays !== 2) replayNotMarked.add(1);
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
