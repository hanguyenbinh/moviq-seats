import { buildDataFile, buildRecords } from './setup';
import { planFor } from './plan';

const NOW = new Date('2026-12-20T10:00:00.000Z');
const counter = () => {
  let n = 0;
  return () => `id-${n++}`;
};

describe('load setup records (R§18)', () => {
  it('L2: seats first, then the waitlist; counters and nextSeq match the rows', () => {
    const rec = buildRecords(planFor('L2'), counter(), NOW);
    expect(rec.users).toHaveLength(500 + 1500 + 500 + 1);
    const [event] = rec.events;
    expect(event).toMatchObject({ key: 'hot', capacity: 500, confirmedCount: 500, waitlistCount: 1500, nextSeq: 2001 });
    const mine = rec.registrations.filter((r) => r.eventId === event.id);
    expect(mine).toHaveLength(2000);
    expect(mine.map((r) => r.seq)).toEqual(Array.from({ length: 2000 }, (_, i) => i + 1));
    expect(mine.slice(0, 500).every((r) => r.status === 'CONFIRMED' && r.confirmedAt)).toBe(true);
    expect(mine.slice(500).every((r) => r.status === 'WAITLISTED' && r.confirmedAt === null)).toBe(true);
    expect(event.startsAt.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('L1: no registrations, one event, users ids unique', () => {
    const rec = buildRecords(planFor('L1'), counter(), NOW);
    expect(rec.registrations).toEqual([]);
    expect(rec.events).toHaveLength(1);
    expect(new Set(rec.users.map((u) => u.id)).size).toBe(rec.users.length);
    expect(rec.events[0].createdBy).toBe(rec.users.find((u) => u.group === 'organizer')!.id);
  });

  it('L9: admins are ADMIN, victims sit on disposable events only', () => {
    const rec = buildRecords(planFor('L9'), counter(), NOW);
    expect(rec.users.filter((u) => u.role === 'ADMIN')).toHaveLength(5);
    const victimIds = new Set(rec.users.filter((u) => u.group === 'victims').map((u) => u.id));
    const disposable = new Set(rec.events.filter((e) => e.key.startsWith('d')).map((e) => e.id));
    const victimRegs = rec.registrations.filter((r) => victimIds.has(r.userId));
    expect(victimRegs).toHaveLength(200);
    expect(victimRegs.every((r) => disposable.has(r.eventId))).toBe(true);
  });

  it('negative: an invalid plan is refused', () => {
    const plan = planFor('L3');
    plan.events[0].confirmed = { group: 'fillers', from: 0, count: 999 };
    expect(() => buildRecords(plan, counter(), NOW)).toThrow(/invalid plan L3/);
  });

  it('data file: tokens only for token groups, events with ids and capacities', () => {
    const plan = planFor('L2');
    const rec = buildRecords(plan, counter(), NOW);
    const tokens = new Map(rec.users.filter((u) => u.group !== 'waitlisted').map((u) => [u.id, `tok-${u.id}`]));
    const file = buildDataFile(plan, rec, tokens, NOW, 'pw');
    expect(file.password).toBe('pw');
    expect(file.scenario).toBe('L2');
    expect(file.events).toEqual([{ id: rec.events[0].id, key: 'hot', capacity: 500 }]);
    expect(file.groups.confirmed).toHaveLength(500);
    expect(file.groups.confirmed[0].token).toBe(`tok-${file.groups.confirmed[0].id}`);
    expect(file.groups.waitlisted[0]).not.toHaveProperty('token');
    expect(file.groups.waitlisted[0].email).toBe('load-waitlisted-0@seats.test');
  });
});
