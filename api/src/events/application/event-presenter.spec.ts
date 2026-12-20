import { etagOf, EventSummary, presentEvent } from './event-presenter';

const summary = (o: Partial<EventSummary> = {}): EventSummary => ({
  id: 'e1',
  title: 'Meetup',
  startsAt: '2026-12-25T12:00:00.000Z',
  capacity: 10,
  confirmedCount: 4,
  waitlistCount: 2,
  status: 'SCHEDULED',
  organizerName: 'Lan',
  version: 7,
  ...o,
});
const BEFORE = new Date('2026-12-25T11:59:59.999Z');
const AT = new Date('2026-12-25T12:00:00.000Z');

/** T060: public event body and ETag (contracts/api.md GET /events/:id; R§6, R§9). */
describe('presentEvent', () => {
  it('happy: every public field; seats left = capacity − confirmed; organizer name; not started before the start', () => {
    expect(presentEvent(summary(), BEFORE)).toEqual({
      id: 'e1',
      title: 'Meetup',
      startsAt: '2026-12-25T12:00:00.000Z',
      capacity: 10,
      seatsLeft: 6,
      confirmedCount: 4,
      waitlistCount: 2,
      status: 'SCHEDULED',
      started: false,
      organizerName: 'Lan',
      version: 7,
    });
  });

  it('edge: started exactly at the start time ("started" = now ≥ starts_at)', () => {
    expect(presentEvent(summary(), AT).started).toBe(true);
  });

  it('edge: a full event → 0 seats left; never negative', () => {
    expect(presentEvent(summary({ confirmedCount: 10 }), BEFORE).seatsLeft).toBe(0);
    expect(presentEvent(summary({ confirmedCount: 11 }), BEFORE).seatsLeft).toBe(0);
  });

  it('edge: a cancelled event keeps its status and counts', () => {
    const body = presentEvent(summary({ status: 'CANCELLED' }), BEFORE);
    expect(body.status).toBe('CANCELLED');
    expect(body.seatsLeft).toBe(6);
  });

  it('negative: the body has no email field (FR-007)', () => {
    expect(Object.keys(presentEvent(summary(), BEFORE))).not.toContain('email');
  });
});

describe('etagOf', () => {
  it('happy: "<v>-open" before the start, "<v>-started" from the start', () => {
    expect(etagOf(7, false)).toBe('"7-open"');
    expect(etagOf(7, true)).toBe('"7-started"');
  });

  it('edge: another version → another tag', () => {
    expect(etagOf(8, false)).not.toBe(etagOf(7, false));
  });
});
