// The L3 / L8 / L9 user: 70% view, 15% sign up, 10% cancel, 5% create (R§18). State lives in the VU (module scope).
import { get, request, unexpectedStatus } from './retry.js';
import { mine, pick } from './data.js';

const etags = {};
const signedUp = [];

function viewIteration(events, token) {
  if (Math.random() < 0.5) {
    get('/events?limit=50', token, 'event_list', [200]);
    return;
  }
  const ev = pick(events);
  const headers = etags[ev.id] ? { 'If-None-Match': etags[ev.id] } : undefined;
  const res = get('/events/' + ev.id, token, 'event_page', [200, 304, 404], headers);
  if (res.headers.Etag) etags[ev.id] = res.headers.Etag;
}

function signUp(scenario, events, token) {
  const ev = pick(events);
  const out = request({
    method: 'POST',
    path: '/events/' + ev.id + '/registrations',
    token: token,
    key: scenario + '-su-' + __VU + '-' + __ITER,
    name: 'signup',
    ok: [200, 201, 409],
  });
  if (out.res.status === 200 || out.res.status === 201) signedUp.push(ev.id);
}

function cancel(scenario, events, token) {
  const id = signedUp.length ? signedUp.splice(Math.floor(Math.random() * signedUp.length), 1)[0] : pick(events).id;
  request({
    method: 'DELETE',
    path: '/events/' + id + '/registrations/me',
    token: token,
    key: scenario + '-ca-' + __VU + '-' + __ITER,
    name: 'cancel',
    ok: [200, 404, 409],
  });
}

function create(scenario, token) {
  const startsAt = new Date(Date.now() + (3 + Math.floor(Math.random() * 30)) * 86400000).toISOString();
  request({
    method: 'POST',
    path: '/events',
    token: token,
    key: scenario + '-cr-' + __VU + '-' + __ITER,
    name: 'create_event',
    body: { title: 'Load made ' + __VU + '-' + __ITER, startsAt: startsAt, capacity: 20 },
    ok: [201],
  });
}

/** One iteration for the VU's user. `users` / `events` are the shared arrays of lib/data.js. */
export function mixedIteration(scenario, users, events) {
  const token = mine(users).token;
  const r = Math.random();
  if (r < 0.7) viewIteration(events, token);
  else if (r < 0.85) signUp(scenario, events, token);
  else if (r < 0.95) cancel(scenario, events, token);
  else create(scenario, token);
}

export { unexpectedStatus };
