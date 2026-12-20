// L3 mixed (R§18): ramp to 2,000 users over 10 min across 50 events (70% view, 15% sign up, 10% cancel, 5% create).
// The 2,000 users run from SHARDS containers (one source IP each: the app limits "any route" per IP, R§11).
// L7 (lag) is judged on this run by check-lag.
import { sleep } from 'k6';
import { events, group } from './lib/data.js';
import { mixedIteration } from './lib/mixed.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L3', 'users');
const evs = events('L3');
const PEAK = users.length;

export const options = {
  scenarios: {
    users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: __ENV.RAMP || '10m', target: PEAK },
        { duration: __ENV.HOLD || '2m', target: PEAK },
      ],
      gracefulRampDown: '30s',
    },
  },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    // no 5xx except 503
    bad_5xx: ['count==0'],
  },
};

export default function () {
  mixedIteration('l3', users, evs);
  sleep(2 + Math.random() * 2);
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
