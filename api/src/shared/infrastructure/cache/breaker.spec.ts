import { Breaker } from './breaker';

/** Coverage review 2026-12-19: circuit breaker of R§9 (5 failures in 10 s → open; half-open after 5 s). */
describe('Breaker', () => {
  it('happy: closed at start; 4 failures keep it closed', () => {
    const b = new Breaker(() => undefined);
    for (let i = 0; i < 4; i++) b.failure(1000 + i);
    expect(b.open).toBe(false);
    expect(b.canTry(1004)).toBe(true);
  });

  it('negative: the 5th failure inside 10 s opens it; no try until 5 s have passed', () => {
    const b = new Breaker(() => undefined);
    for (let i = 0; i < 5; i++) b.failure(1000 + i);
    expect(b.open).toBe(true);
    expect(b.canTry(5003)).toBe(false);
    expect(b.canTry(6004)).toBe(true);
  });

  it('edge: failures older than the window do not count', () => {
    const b = new Breaker(() => undefined);
    for (let i = 0; i < 4; i++) b.failure(0);
    b.failure(10_000);
    expect(b.open).toBe(false);
  });

  it('happy: a success while open closes it and calls onClose once; a success while closed does not', () => {
    const onClose = jest.fn();
    const b = new Breaker(onClose, 1);
    b.success();
    expect(onClose).not.toHaveBeenCalled();
    b.failure(0);
    b.success();
    expect(b.open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('edge: a failure while half-open re-opens it from now', () => {
    const b = new Breaker(() => undefined, 1);
    b.failure(0);
    b.failure(6000);
    expect(b.canTry(6000 + 4999)).toBe(false);
  });
});
