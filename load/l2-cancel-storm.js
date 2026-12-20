// L2 cancel storm (R§18): start = L1 end state; 300 confirmed users cancel while 500 new users sign up.
// The end state is judged by check-l2 (confirmed = 500, promotions = 300, newcomers behind the old waitlist).
import exec from 'k6/execution';
import { events, group } from './lib/data.js';
import { request } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const CANCELS = 300;
const confirmed = group('L2', 'confirmed');
const newcomers = group('L2', 'newcomers');
const hot = events('L2');

export const options = {
  scenarios: {
    cancel: { executor: 'per-vu-iterations', exec: 'cancel', vus: CANCELS, iterations: 1, maxDuration: '120s' },
    signup: { executor: 'per-vu-iterations', exec: 'signup', vus: 500, iterations: 1, maxDuration: '120s' },
  },
  summaryTrendStats: TREND_STATS,
  thresholds: { final_failed: ['count==0'], e2e_ms: ['p(95)<20000'] },
};

export function cancel() {
  const u = confirmed[exec.scenario.iterationInTest];
  request({
    method: 'DELETE',
    path: '/events/' + hot[0].id + '/registrations/me',
    token: u.token,
    key: 'l2-cancel-' + u.id,
    name: 'cancel',
    ok: [200],
  });
}

export function signup() {
  const u = newcomers[exec.scenario.iterationInTest];
  request({
    method: 'POST',
    path: '/events/' + hot[0].id + '/registrations',
    token: u.token,
    key: 'l2-signup-' + u.id,
    name: 'signup',
    ok: [200, 201],
  });
}

export function handleSummary(data) {
  return summaryOutput(data, 0);
}
