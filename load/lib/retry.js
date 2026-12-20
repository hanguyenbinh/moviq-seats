// The client retry rule of contracts/api.md (error table), used by every scenario that writes.
//   IDEMPOTENCY_IN_PROGRESS (409): retry the same key every 1 s, 10 s in total.
//   BUSY_RETRY (503), UNKNOWN_OUTCOME (nginx 502 / 504): retry the same key after Retry-After + jitter, max 3 times.
// Only routes sent with an Idempotency-Key (`key`) are retried; reads and key-less calls are sent once.
import http from 'k6/http';
import { sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

export const BASE = (__ENV.BASE_URL || 'http://172.30.0.10') + '/api';
export const MAX_RETRIES = 3;
export const IN_PROGRESS_TOTAL_MS = 10000;

// Whole call, retries included (R§18 "end-to-end").
export const e2e = new Trend('e2e_ms', true);
export const retriesUsed = new Counter('retries_used');
export const finalFailed = new Counter('final_failed'); // final status outside the call's `ok` list (or still 409 in progress / 5xx)
export const bad5xx = new Counter('bad_5xx'); // any response 5xx other than 503
export const status429 = new Counter('status_429');
export const unexpectedStatus = new Counter('unexpected_status');

export function headers(spec) {
  const h = { 'Content-Type': 'application/json' };
  if (spec.token) h.Authorization = 'Bearer ' + spec.token;
  if (spec.key) h['Idempotency-Key'] = spec.key;
  return Object.assign(h, spec.headers || {});
}

export function requestParams(spec) {
  return { headers: headers(spec), tags: { name: spec.name || spec.method + ' ' + spec.path } };
}

export function bodyOf(spec) {
  if (spec.body === undefined) return spec.method === 'POST' || spec.method === 'PATCH' ? '{}' : null;
  return typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body);
}

/** One HTTP attempt; counts the bad statuses of every attempt. */
export function send(spec) {
  const res = http.request(spec.method, BASE + spec.path, bodyOf(spec), requestParams(spec));
  if (res.status >= 500 && res.status !== 503) bad5xx.add(1);
  if (res.status === 429) status429.add(1);
  return res;
}

export function errorCode(res) {
  if (res.status < 400 || !res.body) return null;
  try {
    return JSON.parse(res.body).code || null;
  } catch (e) {
    return null;
  }
}

/** Seconds to wait before the retry of a 503 / 502 / 504: Retry-After (default 1) plus up to 0.5 s of jitter. */
export function retryDelaySeconds(res) {
  const ra = Number(res.headers['Retry-After']);
  return (ra > 0 ? ra : 1) + Math.random() * 0.5;
}

/**
 * Applies the retry rule to `res` (the first attempt of `spec`), then records the metrics. `started` is Date.now() of
 * the first attempt. Returns { res, retries, ms, replayed, ok }.
 */
export function settle(spec, res, started) {
  let retries = 0;
  let waitedMs = 0;
  while (spec.key) {
    if (res.status === 409 && errorCode(res) === 'IDEMPOTENCY_IN_PROGRESS' && waitedMs < IN_PROGRESS_TOTAL_MS) {
      sleep(1);
      waitedMs += 1000;
      res = send(spec);
    } else if ((res.status === 503 || res.status === 502 || res.status === 504) && retries < MAX_RETRIES) {
      retries++;
      sleep(retryDelaySeconds(res));
      res = send(spec);
    } else {
      break;
    }
  }
  const ms = Date.now() - started;
  const ok = (spec.ok || [200, 201]).indexOf(res.status) >= 0;
  e2e.add(ms);
  if (retries > 0) retriesUsed.add(retries);
  if (!ok) finalFailed.add(1);
  return { res: res, retries: retries, ms: ms, ok: ok, replayed: res.headers['Idempotent-Replayed'] === 'true' };
}

/** Sends `spec` once and applies the retry rule. spec: { method, path, body?, token?, key?, name?, ok?, headers? }. */
export function request(spec) {
  const started = Date.now();
  return settle(spec, send(spec), started);
}

/** Sends the specs in parallel (http.batch), then applies the retry rule to each. */
export function requestBatch(specs) {
  const started = Date.now();
  const responses = http.batch(
    specs.map(function (s) {
      return { method: s.method, url: BASE + s.path, body: bodyOf(s), params: requestParams(s) };
    }),
  );
  return responses.map(function (res, i) {
    if (res.status >= 500 && res.status !== 503) bad5xx.add(1);
    if (res.status === 429) status429.add(1);
    return settle(specs[i], res, started);
  });
}

/** A plain GET (no key, no retry) whose status must be in `ok`; others count as unexpected_status. */
export function get(path, token, name, ok, extraHeaders) {
  const spec = { method: 'GET', path: path, token: token, name: name, headers: extraHeaders };
  const res = send(spec);
  if ((ok || [200]).indexOf(res.status) < 0) unexpectedStatus.add(1);
  return res;
}
