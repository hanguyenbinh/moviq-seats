// L5 polling (R§18): 2,000 users poll the event page (every 5 s, POLL_MS of the web) and notifications (every 15 s,
// NOTIFICATIONS_POLL_MS) with If-None-Match. 50 writers sign up / cancel every 30-60 s (about 1 write/s over 5 events), so ETags change between polls now and then. Event page p95 < 300 ms;
// the 304 share is reported. Pollers run from SHARDS containers (one source IP each, R§11).
import { sleep } from 'k6';
import { Rate } from 'k6/metrics';
import { events, group, mine, pick } from './lib/data.js';
import { get, request } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L5', 'users');
const writers = group('L5', 'writers');
const evs = events('L5');
const notModified = new Rate('not_modified_share'); // 304 / (200 + 304) over both polled routes
const eventNotModified = new Rate('event_page_304_share');
const DURATION = __ENV.DURATION || '5m';

export const options = {
  scenarios: {
    pollers: { executor: 'constant-vus', vus: users.length, duration: DURATION, exec: 'poll' },
    writers: { executor: 'constant-vus', vus: Math.max(1, writers.length), duration: DURATION, exec: 'write' },
  },
  summaryTrendStats: TREND_STATS,
  thresholds: {
    'http_req_duration{name:event_page}': ['p(95)<300'],
  },
};

const etags = {};

export function poll() {
  const u = mine(users);
  if (__ITER === 0) sleep(Math.random() * 5); // spread the first polls over one period
  const started = Date.now();
  const ev = evs[(__VU - 1) % evs.length];
  const eh = etags['e' + ev.id] ? { 'If-None-Match': etags['e' + ev.id] } : undefined;
  const page = get('/events/' + ev.id, u.token, 'event_page', [200, 304], eh);
  if (page.headers.Etag) etags['e' + ev.id] = page.headers.Etag;
  notModified.add(page.status === 304);
  eventNotModified.add(page.status === 304);
  if (__ITER % 3 === 0) {
    const nh = etags.n ? { 'If-None-Match': etags.n } : undefined;
    const notes = get('/notifications', u.token, 'notifications', [200, 304], nh);
    if (notes.headers.Etag) etags.n = notes.headers.Etag;
    notModified.add(notes.status === 304);
  }
  sleep(Math.max(0, 5 - (Date.now() - started) / 1000));
}

export function write() {
  const w = mine(writers);
  const ev = pick(evs);
  request({
    method: 'POST',
    path: '/events/' + ev.id + '/registrations',
    token: w.token,
    key: 'l5-su-' + __VU + '-' + __ITER,
    name: 'signup',
    ok: [200, 201, 409],
  });
  sleep(30 + Math.random() * 30);
  request({
    method: 'DELETE',
    path: '/events/' + ev.id + '/registrations/me',
    token: w.token,
    key: 'l5-ca-' + __VU + '-' + __ITER,
    name: 'cancel',
    ok: [200, 404, 409],
  });
  sleep(30 + Math.random() * 30);
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
