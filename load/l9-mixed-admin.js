// L9 admin mix (R§18): the L3 mix plus 5 admins: capacity up / down, remove, cancel events, disable / enable / delete
// users, bulk actions. Each admin works on its own events (shared events with index % 5 = admin, and its disposable
// events d<admin>-<n>), so a 412 on PATCH can only be a false one (details_version must not move with sign-ups).
// Pass: invariants (run-script), 0 false 412, no 5xx except 503.
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { events, group, wholeGroup, SHARD } from './lib/data.js';
import { mixedIteration } from './lib/mixed.js';
import { get, request } from './lib/retry.js';
import { summaryOutput, TREND_STATS } from './lib/summary.js';

const users = group('L9', 'users');
const admins = wholeGroup('L9', 'admins');
const victims = wholeGroup('L9', 'victims');
const evs = events('L9');
const false412 = new Counter('false_412');
const adminOps = new Counter('admin_ops');
const ADMINS = 5;
const VICTIMS_EACH = 40;
const DURATION = __ENV.DURATION || '12m';

const scenarios = {
  users: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: __ENV.RAMP || '10m', target: users.length },
      { duration: __ENV.HOLD || '2m', target: users.length },
    ],
    gracefulRampDown: '30s',
    exec: 'user',
  },
};
// ADMIN_OPS=none turns the admins off; a comma list (capacity,remove,bulkremove,cancel,bulkcancel,toggle,delete,bulkusers,dashboard)
// keeps only those operations. Used to find which operation hurts (default: all).
const OPS = (__ENV.ADMIN_OPS || 'all').split(',');
const enabled = function (op) {
  return OPS[0] === 'all' || OPS.indexOf(op) >= 0;
};
if (SHARD === 0 && OPS[0] !== 'none') {
  for (let a = 0; a < ADMINS; a++) {
    scenarios['admin' + a] = { executor: 'constant-vus', vus: 1, duration: DURATION, exec: 'admin', env: { ADMIN: String(a) } };
  }
}

export const options = {
  scenarios: scenarios,
  summaryTrendStats: TREND_STATS,
  thresholds: { bad_5xx: ['count==0'], false_412: ['count==0'] },
};

export function user() {
  mixedIteration('l9', users, evs);
  sleep(2 + Math.random() * 2);
}

// Per-admin state (VU scope): which disposable events are cancelled, which victims are deleted.
const cancelledEvents = {};
const deletedVictims = {};

function ownEvents(a) {
  return evs.filter(function (e) {
    if (e.key.indexOf('d' + a + '-') === 0) return true;
    return e.key.charAt(0) === 'e' && Number(e.key.slice(1)) % ADMINS === a;
  });
}

function own(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function changeCapacity(token, ev) {
  const g = get('/admin/events/' + ev.id, token, 'admin_event', [200, 404]);
  if (g.status !== 200) return;
  const etag = g.headers.Etag;
  const body = JSON.parse(g.body);
  const current = body.capacity;
  const confirmed = body.confirmedCount;
  const capacity = Math.random() < 0.5 ? current + 1 + Math.floor(Math.random() * 5) : Math.max(1, Math.max(confirmed, current - 1 - Math.floor(Math.random() * 3)));
  const out = request({
    method: 'PATCH',
    path: '/admin/events/' + ev.id,
    token: token,
    key: 'l9-cap-' + __VU + '-' + __ITER,
    headers: { 'If-Match': etag },
    body: { capacity: capacity },
    name: 'admin_capacity',
    ok: [200, 409],
  });
  if (out.res.status === 412) false412.add(1);
}

function registrationsOf(token, ev, pageSize) {
  const g = get('/admin/events/' + ev.id + '/registrations?status=CONFIRMED&page=1&pageSize=' + pageSize, token, 'admin_registrations', [200, 404]);
  if (g.status !== 200) return [];
  return JSON.parse(g.body).items;
}

function removeOne(token, ev) {
  const items = registrationsOf(token, ev, 20);
  if (!items.length) return;
  const r = own(items);
  request({
    method: 'DELETE',
    path: '/admin/events/' + ev.id + '/registrations/' + r.id,
    token: token,
    key: 'l9-rm-' + __VU + '-' + __ITER,
    name: 'admin_remove',
    ok: [200, 404, 409],
  });
}

function bulkRemove(token, ev) {
  const items = registrationsOf(token, ev, 20).slice(0, 5);
  if (!items.length) return;
  request({
    method: 'POST',
    path: '/admin/events/' + ev.id + '/registrations/bulk-remove',
    token: token,
    key: 'l9-brm-' + __VU + '-' + __ITER,
    body: { registrationIds: items.map(function (i) { return i.id; }) },
    name: 'admin_bulk_remove',
    ok: [200],
  });
}

function cancelEvent(token, a) {
  const live = ownEvents(a).filter(function (e) {
    return e.key.charAt(0) === 'd' && !cancelledEvents[e.id];
  });
  if (!live.length) return;
  const ev = own(live);
  cancelledEvents[ev.id] = true;
  request({ method: 'POST', path: '/admin/events/' + ev.id + '/cancel', token: token, key: 'l9-cx-' + ev.id, name: 'admin_cancel_event', ok: [200, 409] });
}

function bulkCancel(token, a) {
  const live = ownEvents(a).filter(function (e) {
    return e.key.charAt(0) === 'd' && !cancelledEvents[e.id];
  }).slice(0, 2);
  if (!live.length) return;
  live.forEach(function (e) { cancelledEvents[e.id] = true; });
  request({
    method: 'POST',
    path: '/admin/events/bulk-cancel',
    token: token,
    key: 'l9-bcx-' + __VU + '-' + __ITER,
    body: { ids: live.map(function (e) { return e.id; }) },
    name: 'admin_bulk_cancel',
    ok: [200],
  });
}

function myVictims(a) {
  return victims.slice(a * VICTIMS_EACH, (a + 1) * VICTIMS_EACH).filter(function (v) {
    return !deletedVictims[v.id];
  });
}

function toggleVictim(token, a) {
  const list = myVictims(a);
  if (!list.length) return;
  const v = own(list);
  const action = Math.random() < 0.6 ? 'disable' : 'enable';
  request({ method: 'POST', path: '/admin/users/' + v.id + '/' + action, token: token, key: 'l9-' + action + '-' + __VU + '-' + __ITER, name: 'admin_user_' + action, ok: [200, 409] });
}

function deleteVictim(token, a) {
  const list = myVictims(a);
  if (!list.length) return;
  const v = own(list);
  deletedVictims[v.id] = true;
  request({ method: 'DELETE', path: '/admin/users/' + v.id, token: token, key: 'l9-del-' + v.id, name: 'admin_user_delete', ok: [202, 409] });
}

function bulkUsers(token, a) {
  const list = myVictims(a).slice(0, 3);
  if (!list.length) return;
  const action = Math.random() < 0.5 ? 'disable' : 'enable';
  request({
    method: 'POST',
    path: '/admin/users/bulk',
    token: token,
    key: 'l9-bu-' + __VU + '-' + __ITER,
    body: { action: action, ids: list.map(function (v) { return v.id; }) },
    name: 'admin_bulk_users',
    ok: [200],
  });
}

export function admin() {
  const a = Number(__ENV.ADMIN);
  const token = admins[a].token;
  const mine = ownEvents(a);
  const r = Math.random();
  if (r < 0.3) enabled('capacity') && changeCapacity(token, own(mine));
  else if (r < 0.5) enabled('remove') && removeOne(token, own(mine));
  else if (r < 0.6) enabled('bulkremove') && bulkRemove(token, own(mine));
  else if (r < 0.67) enabled('cancel') && cancelEvent(token, a);
  else if (r < 0.7) enabled('bulkcancel') && bulkCancel(token, a);
  else if (r < 0.85) enabled('toggle') && toggleVictim(token, a);
  else if (r < 0.9) enabled('delete') && deleteVictim(token, a);
  else if (r < 0.95) enabled('bulkusers') && bulkUsers(token, a);
  else enabled('dashboard') && get('/admin/dashboard', token, 'admin_dashboard', [200]);
  adminOps.add(1);
  sleep(1.5 + Math.random());
}

export function handleSummary(data) {
  return summaryOutput(data, __ENV.SHARD || 0);
}
