// Reads the file `api/src/load/setup.ts` wrote to the `load-data` volume (k6 `open()` works in the init context only).
// SHARD / SHARDS split a group over several k6 containers (one source IP each, R§11): item i belongs to shard i % SHARDS.
import { SharedArray } from 'k6/data';

export const SHARD = Number(__ENV.SHARD || 0);
export const SHARDS = Number(__ENV.SHARDS || 1);
const DIR = __ENV.LOAD_DATA_DIR || '/load-data';

/** Items of group `name` for this shard: { id, email, token? }. Call from the init context. */
export function group(scenario, name) {
  return new SharedArray(scenario + ':' + name + ':' + SHARD, function () {
    const all = JSON.parse(open(DIR + '/' + scenario + '.json')).groups[name] || [];
    return all.filter(function (_, i) {
      return i % SHARDS === SHARD;
    });
  });
}

/** Whole group, every shard (admins, victims). */
export function wholeGroup(scenario, name) {
  return new SharedArray(scenario + ':' + name + ':all', function () {
    return JSON.parse(open(DIR + '/' + scenario + '.json')).groups[name] || [];
  });
}

/** Events of the scenario: { id, key, capacity }. */
export function events(scenario) {
  return new SharedArray(scenario + ':events', function () {
    return JSON.parse(open(DIR + '/' + scenario + '.json')).events;
  });
}

/** The item of this VU (VU numbers start at 1 in each container). */
export function mine(list) {
  return list[(__VU - 1) % list.length];
}

export function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}
