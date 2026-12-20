// L1 hot burst (R§18): 2,000 users sign up for one event (capacity 500) within 1 s, contract retry rule.
// Two k6 containers (two source IPs, 1,000 users each): nginx limits one IP to a burst of 2,000 requests (R§11, profile load).
import exec from 'k6/execution';
import { events, group } from './lib/data.js';
import { request } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L1', 'users');
const hot = events('L1');

export const options = {
  scenarios: { burst: { executor: 'per-vu-iterations', vus: users.length, iterations: 1, maxDuration: '120s' } },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    // every request ends 200 / 201 within 3 retries
    final_failed: ['count==0'],
    // p95 end to end (retries included) < 20 s
    e2e_ms: ['p(95)<20000'],
  },
};

export default function () {
  request({
    method: 'POST',
    path: '/events/' + hot[0].id + '/registrations',
    token: users[exec.scenario.iterationInTest].token,
    key: 'l1-' + exec.scenario.iterationInTest,
    name: 'signup',
    ok: [200, 201],
  });
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
