import { evaluateL1 } from './check-l1';
import { evaluateL2, L2Params, PromotionRow } from './check-l2';
import { evaluateL4 } from './check-l4';
import { evaluateLag, percentile } from './check-lag';
import { EventCounters, Row } from './reads';

let n = 0;
const row = (group: string, index: number, status: Row['status'], seq: number): Row => ({
  id: `r${n++}`,
  userId: `${group}-${index}`,
  group,
  index,
  status,
  seq,
});
const ev = (capacity: number, confirmedCount: number, waitlistCount: number): EventCounters => ({ id: 'e', capacity, confirmedCount, waitlistCount });

/** `users` first-come rows: the first `capacity` confirmed. */
const l1Rows = (users: number, capacity: number): Row[] =>
  Array.from({ length: users }, (_, i) => row('users', i, i < capacity ? 'CONFIRMED' : 'WAITLISTED', i + 1));

describe('evaluateL1', () => {
  it('happy: capacity confirmed, the rest waiting in order', () => {
    expect(evaluateL1(ev(5, 5, 15), l1Rows(20, 5), 20, 5)).toEqual([]);
  });
  it('negative: a seat jump, a short split, a duplicate user and wrong counters are reported', () => {
    const rows = l1Rows(20, 5);
    rows[2].seq = 99; // a confirmed row after a waiting one
    rows[19] = { ...rows[18], id: 'dup' }; // user 18 twice, user 19 missing
    const out = evaluateL1(ev(5, 4, 15), rows, 20, 5);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^seat-jump/), expect.stringMatching(/^duplicate-rows/), expect.stringMatching(/^users-with-a-row: 19\/20/), expect.stringMatching(/^counters/)]));
  });
  it('edge: two waiting rows with one seq, and a cancelled row', () => {
    const rows = l1Rows(10, 2);
    rows[5].seq = rows[6].seq;
    rows[9].status = 'CANCELLED';
    const out = evaluateL1(ev(2, 2, 7), rows, 10, 2);
    expect(out).toEqual(expect.arrayContaining(['cancelled-rows: 1', 'positions: two waiting rows share a seq']));
  });
});

const P: L2Params = { capacity: 4, oldWaitlist: 6, cancels: 2, newcomers: 3 };
/** The L2 end state: confirmed 0,1 cancelled; old waiters 0,1 promoted; 4 old + 3 newcomers waiting. */
function l2Rows(): { rows: Row[]; promotions: PromotionRow[] } {
  const rows: Row[] = [
    row('confirmed', 0, 'CANCELLED', 1),
    row('confirmed', 1, 'CANCELLED', 2),
    row('confirmed', 2, 'CONFIRMED', 3),
    row('confirmed', 3, 'CONFIRMED', 4),
    ...Array.from({ length: 6 }, (_, i) => row('waitlisted', i, i < 2 ? 'CONFIRMED' : 'WAITLISTED', 5 + i)),
    ...Array.from({ length: 3 }, (_, i) => row('newcomers', i, 'WAITLISTED', 20 + i)),
  ];
  const promotions = rows.filter((r) => r.group === 'waitlisted' && r.status === 'CONFIRMED').map((r) => ({ registrationId: r.id, reason: 'CANCEL' }));
  return { rows, promotions };
}

describe('evaluateL2', () => {
  it('happy: 300-style end state at small scale', () => {
    const { rows, promotions } = l2Rows();
    expect(evaluateL2(ev(4, 4, 7), rows, promotions, P)).toEqual([]);
  });
  it('negative: a newcomer ahead of the old waitlist, or confirmed, is reported', () => {
    const { rows, promotions } = l2Rows();
    rows[rows.length - 1].seq = 7; // before old waiter seq 10
    rows[rows.length - 2].status = 'CONFIRMED';
    const out = evaluateL2(ev(4, 4, 7), rows, promotions, P);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^newcomer-ahead/), expect.stringMatching(/^newcomer-not-waitlisted/), expect.stringMatching(/^confirmed: 5\/4/)]));
  });
  it('negative: promoting the wrong waiter, a missing promotion row and a wrong cancel are reported', () => {
    const { rows, promotions } = l2Rows();
    rows[6].status = 'WAITLISTED'; // waiter 1 not promoted ...
    rows[9].status = 'CONFIRMED'; // ... waiter 4 promoted instead
    rows[3].status = 'CANCELLED'; // a third cancel, outside the first two
    const out = evaluateL2(ev(4, 4, 7), rows, promotions.slice(0, 1), P);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^promotion-order/), expect.stringMatching(/^promotions: 1 rows/), expect.stringMatching(/^cancelled: 3\/2/), expect.stringMatching(/^counters/)]));
  });
  it('edge: a promotion row pointing at a row that is not a promoted old waiter', () => {
    const { rows, promotions } = l2Rows();
    const out = evaluateL2(ev(4, 4, 7), rows, [...promotions.slice(0, 1), { registrationId: 'nope', reason: 'CANCEL' }], P);
    expect(out).toContain('promotion-target: nope is not a promoted old waiter');
  });
});

describe('evaluateL4', () => {
  it('happy: one row per user, one outbox event per row', () => {
    expect(evaluateL4(ev(5, 5, 5), l1Rows(10, 5), 10, 10, 5)).toEqual([]);
  });
  it('negative: a replay that ran twice (extra row, extra outbox event) is reported', () => {
    const rows = [...l1Rows(10, 5), row('users', 3, 'WAITLISTED', 50)];
    const out = evaluateL4(ev(5, 5, 5), rows, 11, 10, 5);
    expect(out).toEqual(expect.arrayContaining([expect.stringMatching(/^duplicate-rows/), 'rows: 11/10', 'sign-up-outbox-events: 11/10']));
  });
});

describe('evaluateLag', () => {
  it('percentile is nearest-rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([7], 95)).toBe(7);
  });
  it('happy: p95 under the limit and 0 dead', () => {
    expect(evaluateLag([10, 20, 30, 4000], 0)).toEqual([]);
  });
  it('negative: p95 over the limit, a dead delivery, and an empty sample', () => {
    expect(evaluateLag(Array.from({ length: 20 }, () => 6000), 2)).toEqual(['lag-p95: 6000 ms >= 5000 ms', 'dead-deliveries: 2']);
    expect(evaluateLag([], 0)).toEqual(['lag: no notifications to measure']);
  });
  it('edge: exactly the limit fails (strict <)', () => {
    expect(evaluateLag([5000], 0)).toEqual(['lag-p95: 5000 ms >= 5000 ms']);
  });
});
