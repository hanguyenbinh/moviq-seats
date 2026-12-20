import { isAcquireTimeout, isBusyDbError, isDeadlock, pgCode } from './transient-errors';

/** Coverage review 2026-12-19: "busy, retry" store errors (R§4). */
describe('transient errors', () => {
  it('happy: pgCode reads code, sqlState, or a wrapped previous error', () => {
    expect(pgCode({ code: '55P03' })).toBe('55P03');
    expect(pgCode({ sqlState: '57014' })).toBe('57014');
    expect(pgCode({ previous: { previous: { code: '40P01' } } })).toBe('40P01');
  });

  it('negative: pgCode of null, a string, or an object without codes → undefined', () => {
    expect(pgCode(null)).toBeUndefined();
    expect(pgCode('55P03')).toBeUndefined();
    expect(pgCode({ code: 55 })).toBeUndefined();
  });

  it.each(['55P03', '57014', '40P01'])('happy: SQLSTATE %s is busy', (code) => {
    expect(isBusyDbError(Object.assign(new Error('x'), { code }))).toBe(true);
  });

  it('negative: another SQLSTATE or no code is not busy', () => {
    expect(isBusyDbError({ code: '23505' })).toBe(false);
    expect(isBusyDbError(new Error('boom'))).toBe(false);
  });

  it('happy: pool acquire timeouts are busy (by name or message)', () => {
    expect(isAcquireTimeout(Object.assign(new Error('x'), { name: 'KnexTimeoutError' }))).toBe(true);
    expect(isBusyDbError(new Error('Knex: Timeout acquiring a connection. The pool is probably full.'))).toBe(true);
    expect(isAcquireTimeout({ name: 'KnexTimeoutError' })).toBe(false);
  });

  it('happy: deadlock only for 40P01', () => {
    expect(isDeadlock({ code: '40P01' })).toBe(true);
    expect(isDeadlock({ code: '55P03' })).toBe(false);
  });
});
