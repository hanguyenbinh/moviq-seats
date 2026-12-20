import { dayBounds, isTimeZone } from './day-bounds';

const iso = (r: { from: Date; to: Date }) => [r.from.toISOString(), r.to.toISOString()];

/** Dashboard "today" in the caller's IANA zone (R§13). */
describe('dayBounds', () => {
  it('happy: UTC day', () => {
    expect(iso(dayBounds(new Date('2026-12-19T10:00:00Z'), 'UTC'))).toEqual(['2026-12-19T00:00:00.000Z', '2026-12-20T00:00:00.000Z']);
  });

  it('happy: a zone ahead of UTC starts the day the evening before (Ho Chi Minh, +7)', () => {
    expect(iso(dayBounds(new Date('2026-12-19T20:00:00Z'), 'Asia/Ho_Chi_Minh'))).toEqual(['2026-12-19T17:00:00.000Z', '2026-12-20T17:00:00.000Z']);
  });

  it('edge: a zone behind UTC (New York, -5): 03:00Z is still the day before', () => {
    expect(iso(dayBounds(new Date('2026-12-19T03:00:00Z'), 'America/New_York'))).toEqual(['2026-12-18T05:00:00.000Z', '2026-12-19T05:00:00.000Z']);
  });

  it('edge: DST spring-forward day is 23 h, fall-back day is 25 h (New York)', () => {
    expect(iso(dayBounds(new Date('2026-03-08T12:00:00Z'), 'America/New_York'))).toEqual(['2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z']);
    expect(iso(dayBounds(new Date('2026-11-01T12:00:00Z'), 'America/New_York'))).toEqual(['2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z']);
  });

  it('edge: the bounds are [from, to): now at local midnight belongs to the new day', () => {
    expect(iso(dayBounds(new Date('2026-12-19T17:00:00Z'), 'Asia/Ho_Chi_Minh'))).toEqual(['2026-12-19T17:00:00.000Z', '2026-12-20T17:00:00.000Z']);
  });
});

describe('isTimeZone', () => {
  it('accepts IANA names and rejects anything else', () => {
    expect(isTimeZone('Asia/Ho_Chi_Minh')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Mars/Base')).toBe(false);
    expect(isTimeZone('')).toBe(false);
  });
});
