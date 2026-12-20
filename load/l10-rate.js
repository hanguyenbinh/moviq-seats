// L10 fixed rate (stress): RPS requests every second for DURATION, whatever the response time (constant-arrival-rate).
//   RPS=2000 DURATION=60s node scripts/load-run.mjs L10      (defaults: 500 requests per second, 60 s)
// 8 of every 10 requests are sign-ups to one event (capacity 500), each from a different user that has a token already
// (setup.ts makes one user per planned sign-up, so nobody signs up twice); the other 2 are reads (event list, event page).
// The load is split over 5 k6 containers (5 source IPs); each sends RPS / 5. dropped_iterations > 0 means k6 could not
// keep the rate (no free VU): the system was slower than the rate asked for.
import exec from 'k6/execution';
import { events, group, SHARDS } from './lib/data.js';
import { get, request } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const RPS = Number(__ENV.RPS) > 0 ? Math.floor(Number(__ENV.RPS)) : 500;
const DURATION = /^\d+(s|m)?$/.test(__ENV.DURATION || '') ? (/[sm]$/.test(__ENV.DURATION) ? __ENV.DURATION : __ENV.DURATION + 's') : '60s';
const RATE = Math.max(1, Math.round(RPS / SHARDS)); // requests per second from this container

const users = group('L10', 'users');
const hot = events('L10')[0];

export const options = {
  scenarios: {
    rate: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.min(RATE * 2, 2000),
      maxVUs: Math.min(RATE * 10, 4000),
      gracefulStop: '30s',
    },
  },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    // no server error other than 503 BUSY_RETRY (which the client retries)
    bad_5xx: ['count==0'],
    // every sign-up ends 200 / 201 after the contract retry rule
    final_failed: ['count==0'],
  },
};

// Iterations 0, 1, 2, 3 of every 5 are sign-ups, iteration 4 a read: 80 / 20.
export default function () {
  const i = exec.scenario.iterationInTest;
  const signupIndex = Math.floor(i / 5) * 4 + (i % 5);
  if (i % 5 !== 4 && signupIndex < users.length) {
    const u = users[signupIndex];
    request({
      method: 'POST',
      path: '/events/' + hot.id + '/registrations',
      token: u.token,
      key: 'l10-' + u.id,
      name: 'signup',
      ok: [200, 201],
    });
  } else if (i % 2 === 0) {
    get('/events', null, 'list');
  } else {
    get('/events/' + hot.id, null, 'event');
  }
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
