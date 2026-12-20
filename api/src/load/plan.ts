/**
 * What `setup.ts` creates for each k6 scenario of R§18 (pure data: no I/O, so it is unit-tested). The k6 scripts and the
 * `check-*` tools read the same names and numbers from here or from the data file `setup.ts` writes.
 */
export type ScenarioName = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L8' | 'L9' | 'L10';

export const SCENARIO_NAMES: readonly ScenarioName[] = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L8', 'L9', 'L10'];

/** A group of users: `token` groups get a 12 h JWT in the data file; the others only a login (email + SEED_PASSWORD). */
export interface UserGroup {
  name: string;
  count: number;
  role?: 'USER' | 'ADMIN';
  token: boolean;
}

/** `count` users of `group`, starting at index `from`, registered before the run. */
export interface Fill {
  group: string;
  from: number;
  count: number;
}

export interface EventPlan {
  key: string;
  capacity: number;
  startsInDays: number;
  confirmed?: Fill;
  waitlisted?: Fill;
}

export interface ScenarioPlan {
  name: ScenarioName;
  groups: UserGroup[];
  events: EventPlan[];
}

/** R§18 numbers shared with the checks and the k6 scripts. */
export const L1 = { users: 2000, capacity: 500 } as const;
export const L2 = { capacity: 500, waitlisted: 1500, cancels: 300, newcomers: 500 } as const;
export const L4 = { users: 1000, capacity: 500 } as const;
export const L5 = { users: 2000, events: 5, capacity: 100, writers: 50 } as const;
export const L6 = { logins: 500 } as const;
export const L3 = { users: 2000, events: 50, capacity: 30, fillers: 60 } as const;
export const L8 = { users: 500 } as const;
export const L9 = { admins: 5, victims: 200, disposablePerAdmin: 5, victimsPerEvent: 8 } as const;
/** L10 fixed rate: RPS requests per second for DURATION; 80% are sign-ups to one event (one new user each), 20% reads. */
export const L10 = { capacity: 500, signupShare: 0.8, defaultRps: 500, defaultDurationSec: 60 } as const;

const positive = (n: number): number | undefined => (Number.isFinite(n) && n > 0 ? n : undefined);

/** RPS (requests per second) and DURATION ("60", "60s" or "2m") from the environment; a bad or missing value uses the default. */
export function l10Settings(env: Record<string, string | undefined>): { rps: number; durationSec: number } {
  const rps = positive(Math.floor(Number(env.RPS || NaN))) ?? L10.defaultRps;
  const m = /^(\d+)(s|m)?$/.exec((env.DURATION ?? '').trim());
  const durationSec = (m ? positive(Number(m[1]) * (m[2] === 'm' ? 60 : 1)) : undefined) ?? L10.defaultDurationSec;
  return { rps, durationSec };
}

/** One user per sign-up: every sign-up of the run comes from a different account. */
export const l10Users = (rps: number, durationSec: number): number => Math.ceil(rps * durationSec * L10.signupShare);

export const eventTitle = (key: string): string => `Load ${key}`;
export const userEmail = (group: string, index: number): string => `load-${group}-${index}@seats.test`;
const EMAIL = /^load-([a-z]+)-(\d+)@seats\.test$/;
/** Inverse of `userEmail`; null for any other address. */
export function parseUserEmail(email: string): { group: string; index: number } | null {
  const m = EMAIL.exec(email);
  return m ? { group: m[1], index: Number(m[2]) } : null;
}

/** 50 shared events, each full (30 confirmed) with a waitlist of 20 so that cancels promote. */
function mixedEvents(count: number, startDays: number): EventPlan[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `e${i}`,
    capacity: L3.capacity,
    startsInDays: startDays + (i % 10),
    confirmed: { group: 'fillers', from: 0, count: L3.capacity },
    waitlisted: { group: 'fillers', from: L3.capacity, count: 20 },
  }));
}

function rawPlan(name: string): ScenarioPlan {
  switch (name) {
    case 'L1':
      return {
        name,
        groups: [{ name: 'users', count: L1.users, token: true }],
        events: [{ key: 'hot', capacity: L1.capacity, startsInDays: 7 }],
      };
    case 'L2':
      return {
        name,
        groups: [
          { name: 'confirmed', count: L2.capacity, token: true },
          { name: 'waitlisted', count: L2.waitlisted, token: false },
          { name: 'newcomers', count: L2.newcomers, token: true },
        ],
        events: [
          {
            key: 'hot',
            capacity: L2.capacity,
            startsInDays: 7,
            confirmed: { group: 'confirmed', from: 0, count: L2.capacity },
            waitlisted: { group: 'waitlisted', from: 0, count: L2.waitlisted },
          },
        ],
      };
    case 'L3':
      return {
        name,
        groups: [
          { name: 'users', count: L3.users, token: true },
          { name: 'fillers', count: L3.fillers, token: false },
        ],
        events: mixedEvents(L3.events, 7),
      };
    case 'L4':
      return {
        name,
        groups: [{ name: 'users', count: L4.users, token: true }],
        events: [{ key: 'hot', capacity: L4.capacity, startsInDays: 7 }],
      };
    case 'L5':
      return {
        name,
        groups: [
          { name: 'users', count: L5.users, token: true },
          { name: 'writers', count: L5.writers, token: true },
        ],
        events: Array.from({ length: L5.events }, (_, i) => ({ key: `e${i}`, capacity: L5.capacity, startsInDays: 7 + i })),
      };
    case 'L6':
      return { name, groups: [{ name: 'users', count: L6.logins, token: false }], events: [] };
    case 'L8':
      return {
        name,
        groups: [
          { name: 'users', count: L8.users, token: true },
          { name: 'fillers', count: L3.fillers, token: false },
        ],
        events: mixedEvents(L3.events, 7),
      };
    case 'L9': {
      const base = rawPlan('L3');
      const disposable: EventPlan[] = [];
      for (let a = 0; a < L9.admins; a++) {
        for (let n = 0; n < L9.disposablePerAdmin; n++) {
          const idx = a * L9.disposablePerAdmin + n;
          disposable.push({
            key: `d${a}-${n}`,
            capacity: L3.capacity,
            startsInDays: 7 + (n % 5),
            confirmed: { group: 'victims', from: idx * L9.victimsPerEvent, count: L9.victimsPerEvent },
          });
        }
      }
      return {
        name,
        groups: [
          ...base.groups,
          { name: 'admins', count: L9.admins, role: 'ADMIN', token: true },
          { name: 'victims', count: L9.victims, token: false },
        ],
        events: [...base.events, ...disposable],
      };
    }
    case 'L10': {
      const { rps, durationSec } = l10Settings(process.env);
      return {
        name,
        groups: [{ name: 'users', count: l10Users(rps, durationSec), token: true }],
        events: [{ key: 'hot', capacity: L10.capacity, startsInDays: 7 }],
      };
    }
    default:
      throw new Error(`unknown scenario "${name}" (expected one of ${SCENARIO_NAMES.join(', ')})`);
  }
}

/** The scenario's plan; every plan with events also gets the `organizer` user that owns them (no token). */
export function planFor(name: string): ScenarioPlan {
  const plan = rawPlan(name);
  if (plan.events.length === 0) return plan;
  return { ...plan, groups: [...plan.groups, { name: 'organizer', count: 1, token: false }] };
}

/** One line per rule the plan breaks (a fill outside its group, a group too small, duplicate keys). */
export function validatePlan(plan: ScenarioPlan): string[] {
  const out: string[] = [];
  const size = new Map(plan.groups.map((g) => [g.name, g.count]));
  const keys = new Set<string>();
  if (plan.events.length > 0 && !size.has('organizer')) out.push('no organizer owns the events');
  for (const e of plan.events) {
    if (keys.has(e.key)) out.push(`duplicate event key ${e.key}`);
    keys.add(e.key);
    if (e.confirmed && e.confirmed.count > e.capacity) out.push(`${e.key}: confirmed fill above capacity`);
    for (const f of [e.confirmed, e.waitlisted]) {
      if (f && f.from + f.count > (size.get(f.group) ?? 0)) out.push(`${e.key}: fill of ${f.group} exceeds the group`);
    }
  }
  return out;
}
