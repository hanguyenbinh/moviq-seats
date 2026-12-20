import { L2, L3, L9, parseUserEmail, planFor, SCENARIO_NAMES, userEmail, validatePlan } from './plan';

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
