// L6 limits (R§18, profile `limits`): 500 logins in 10 s from 5 source IPs (5 k6 containers, 100 logins each).
// Pass: every over-limit request gets 429 + Retry-After; nothing but 200 / 401 / 429 comes back; the limits did trigger.
import { sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { BASE, errorCode } from './lib/retry.js';
import { group } from './lib/data.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L6', 'users');
const PASSWORD = JSON.parse(open((__ENV.LOAD_DATA_DIR || '/load-data') + '/L6.json')).password;
const login200 = new Counter('login_200');
const login401 = new Counter('login_401');
const login429 = new Counter('login_429');
const missingRetryAfter = new Counter('limit_429_missing_retry_after');
const otherStatus = new Counter('login_other_status');

export const options = {
  scenarios: { burst: { executor: 'per-vu-iterations', vus: 100, iterations: 1, maxDuration: '60s' } },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    limit_429_missing_retry_after: ['count==0'],
    login_other_status: ['count==0'],
    login_429: ['count>0'],
  },
};

export default function () {
  sleep(Math.random() * 10); // 100 logins spread over 10 s in this container
  const u = users[exec.scenario.iterationInTest % users.length];
  const res = http.post(BASE + '/auth/login', JSON.stringify({ email: u.email, password: PASSWORD }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'login' },
  });
  if (res.status === 200) login200.add(1);
  else if (res.status === 401) login401.add(1);
  else if (res.status === 429) {
    login429.add(1);
    const code = errorCode(res);
    if (!(Number(res.headers['Retry-After']) > 0) || (code !== 'RATE_LIMITED' && code !== 'TOO_MANY_ATTEMPTS')) missingRetryAfter.add(1);
  } else otherStatus.add(1);
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
