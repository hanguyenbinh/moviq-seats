import { L10, L2, L3, L9, l10Settings, l10Users, parseUserEmail, planFor, SCENARIO_NAMES, userEmail, validatePlan } from './plan';

describe('load plan (R§18)', () => {
  it.each(SCENARIO_NAMES)('%s: the plan is valid and every event has an owner', (name) => {
    const plan = planFor(name);
    expect(plan.name).toBe(name);
    expect(validatePlan(plan)).toEqual([]);
    if (plan.events.length) expect(plan.groups.some((g) => g.name === 'organizer')).toBe(true);
  });

  it('L1: 2,000 users, one event of capacity 500', () => {
    const p = planFor('L1');
    expect(p.groups.find((g) => g.name === 'users')).toMatchObject({ count: 2000, token: true });
    expect(p.events).toMatchObject([{ key: 'hot', capacity: 500 }]);
    expect(p.events[0].confirmed).toBeUndefined();
  });

  it('L2: the L1 end state, 500 confirmed + 1,500 waiting, 500 newcomers', () => {
    const p = planFor('L2');
    expect(p.events[0].confirmed).toEqual({ group: 'confirmed', from: 0, count: L2.capacity });
    expect(p.events[0].waitlisted).toEqual({ group: 'waitlisted', from: 0, count: L2.waitlisted });
    expect(p.groups.find((g) => g.name === 'newcomers')?.count).toBe(500);
  });

  it('L3: 50 full events with a waitlist', () => {
    const p = planFor('L3');
    expect(p.events).toHaveLength(L3.events);
    expect(p.events.every((e) => e.confirmed?.count === e.capacity && (e.waitlisted?.count ?? 0) > 0)).toBe(true);
  });

  it('L10: defaults 500 requests per second for 60 s; 80% are sign-ups, one user each', () => {
    expect(l10Settings({})).toEqual({ rps: 500, durationSec: 60 });
    expect(l10Users(500, 60)).toBe(24000);
    const p = planFor('L10');
    expect(p.events).toMatchObject([{ key: 'hot', capacity: L10.capacity }]);
    expect(p.groups.find((g) => g.name === 'users')).toMatchObject({ count: l10Users(L10.defaultRps, L10.defaultDurationSec), token: true });
  });

  it('L10: RPS and DURATION (seconds or "Ns" / "Nm") size the users', () => {
    expect(l10Settings({ RPS: '2000', DURATION: '2m' })).toEqual({ rps: 2000, durationSec: 120 });
    expect(l10Settings({ RPS: '1000', DURATION: '45s' })).toEqual({ rps: 1000, durationSec: 45 });
    expect(l10Settings({ RPS: '300', DURATION: '30' })).toEqual({ rps: 300, durationSec: 30 });
    expect(l10Users(2000, 120)).toBe(192000);
  });

  it('validation: L10 refuses a missing, zero, negative or non-numeric rate or duration by using the defaults', () => {
    expect(l10Settings({ RPS: '0', DURATION: '-5s' })).toEqual({ rps: 500, durationSec: 60 });
    expect(l10Settings({ RPS: 'fast', DURATION: 'soon' })).toEqual({ rps: 500, durationSec: 60 });
    expect(l10Settings({ RPS: '', DURATION: '' })).toEqual({ rps: 500, durationSec: 60 });
  });

  it('L6: users only (they log in), no events, no tokens', () => {
    const p = planFor('L6');
    expect(p.events).toEqual([]);
    expect(p.groups).toEqual([{ name: 'users', count: 500, token: false }]);
  });

  it('L9: admins with the ADMIN role, disposable events cover all victims once', () => {
    const p = planFor('L9');
    expect(p.groups.find((g) => g.name === 'admins')).toMatchObject({ count: L9.admins, role: 'ADMIN', token: true });
    const disposable = p.events.filter((e) => e.key.startsWith('d'));
    expect(disposable).toHaveLength(L9.admins * L9.disposablePerAdmin);
    expect(disposable.reduce((n, e) => n + (e.confirmed?.count ?? 0), 0)).toBe(L9.victims);
  });

  it('negative: an unknown scenario is refused, with the valid names', () => {
    expect(() => planFor('L7')).toThrow(/unknown scenario "L7".*L1, L2/);
  });

  it('validatePlan reports a fill above capacity, outside its group, a duplicate key and a missing organizer', () => {
    const plan = planFor('L1');
    const bad = {
      ...plan,
      groups: plan.groups.filter((g) => g.name !== 'organizer'),
      events: [
        { key: 'a', capacity: 2, startsInDays: 1, confirmed: { group: 'users', from: 0, count: 3 } },
        { key: 'a', capacity: 2, startsInDays: 1, waitlisted: { group: 'users', from: 1999, count: 5 } },
      ],
    };
    const lines = validatePlan(bad);
    expect(lines).toEqual(
      expect.arrayContaining([
        'no organizer owns the events',
        'a: confirmed fill above capacity',
        'duplicate event key a',
        'a: fill of users exceeds the group',
      ]),
    );
  });

  it('emails round-trip; foreign emails parse to null', () => {
    expect(parseUserEmail(userEmail('newcomers', 42))).toEqual({ group: 'newcomers', index: 42 });
    expect(parseUserEmail('alice@seats.test')).toBeNull();
    expect(parseUserEmail('')).toBeNull();
  });
});
