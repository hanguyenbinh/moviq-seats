// L8 soak (R§18): 500 users, 30 min mixed (the L3 mix at a steady 500). Memory and connections are sampled on the host by
// load/sample-stats.mjs; this script only drives the load. Pass of the k6 side: no 5xx except 503.
import { sleep } from 'k6';
import { events, group } from './lib/data.js';
import { mixedIteration } from './lib/mixed.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L8', 'users');
const evs = events('L8');

export const options = {
  scenarios: {
    soak: { executor: 'constant-vus', vus: users.length, duration: __ENV.DURATION || '30m', gracefulStop: '30s' },
  },
  summaryTrendStats: TREND_STATS,
  thresholds: { bad_5xx: ['count==0'] },
};

export default function () {
  mixedIteration('l8', users, evs);
  sleep(2 + Math.random() * 4);
}

export function handleSummary(data) {
  return summaryOutput(data, 0);
}
