import { DomainError } from '../domain/domain-error';
import { encodeCursor, isCursorTimestamp, isCursorUuid, parseCursor, parseCursorOf, parseLimit, parsePositiveInt, parseSort } from './list-params';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as DomainError).fields;
  }
  throw new Error('expected a throw');
};

/** Coverage review 2026-12-19: list query parameters (contracts/api.md §Lists; R§12). */
describe('list params', () => {
  it('happy: a cursor round-trips; absent or empty → undefined', () => {
    expect(parseCursor(encodeCursor({ seq: 3 }))).toEqual({ seq: 3 });
    expect(parseCursor(undefined)).toBeUndefined();
    expect(parseCursor('')).toBeUndefined();
  });

  it.each(['%%%', encodeCursor(5), encodeCursor(null), Buffer.from('{oops').toString('base64url')])('validation: cursor %p → cursor rule', (raw) => {
    expect(fieldsOf(() => parseCursor(raw))).toEqual([{ field: 'cursor', rule: 'cursor', params: {} }]);
  });

  it('happy/negative: parseCursorOf checks the decoded shape', () => {
    expect(parseCursorOf(encodeCursor({ seq: 1 }), (k) => typeof k.seq === 'number')).toEqual({ seq: 1 });
    expect(parseCursorOf(undefined, () => false)).toBeUndefined();
    expect(fieldsOf(() => parseCursorOf(encodeCursor({ seq: 'x' }), (k) => typeof k.seq === 'number'))).toEqual([
      { field: 'cursor', rule: 'cursor', params: {} },
    ]);
  });

  it('happy: limit default 50, 1 and 100 accepted', () => {
    expect(parseLimit(undefined)).toBe(50);
    expect(parseLimit('')).toBe(50);
    expect(parseLimit('1')).toBe(1);
    expect(parseLimit('100')).toBe(100);
  });

  it.each([
    ['0', 'min', { min: 1 }],
    ['101', 'max', { max: 100 }],
    ['1.5', 'integer', {}],
    ['-1', 'integer', {}],
    ['abc', 'integer', {}],
  ])('validation: limit %p → %s', (raw, rule, params) => {
    expect(fieldsOf(() => parseLimit(raw))).toEqual([{ field: 'limit', rule, params }]);
  });

  it('edge: parsePositiveInt without a max; beyond the safe integer range → integer', () => {
    expect(parsePositiveInt('123456', 'minVersion')).toBe(123456);
    expect(fieldsOf(() => parsePositiveInt('99999999999999999999', 'minVersion'))).toEqual([
      { field: 'minVersion', rule: 'integer', params: {} },
    ]);
  });

  it('happy: sort from the allow-list; absent → fallback', () => {
    const fb = { field: 'name' as const, dir: 'asc' as const };
    expect(parseSort('createdAt:desc', ['name', 'createdAt'], fb)).toEqual({ field: 'createdAt', dir: 'desc' });
    expect(parseSort(undefined, ['name'], fb)).toEqual(fb);
    expect(parseSort('', ['name'], fb)).toEqual(fb);
  });

  it.each(['email:asc', 'name', 'name:up'])('validation: sort %p → sort rule', (raw) => {
    expect(fieldsOf(() => parseSort(raw, ['name'], { field: 'name', dir: 'asc' }))).toEqual([{ field: 'sort', rule: 'sort', params: {} }]);
  });
});

/** Review finding A2: one strict key check for every cursor decoder (contracts/api.md:29; R§12). */
describe('cursor key checks', () => {
  const U = '0190a6f0-0000-7000-8000-000000000000';

  it('happy: a real uuid and a round-tripping ISO timestamp pass', () => {
    expect(isCursorUuid(U)).toBe(true);
    expect(isCursorUuid(U.toUpperCase())).toBe(true);
    expect(isCursorTimestamp('2026-12-01T10:00:00.000Z')).toBe(true);
    expect(isCursorTimestamp('1970-01-01T00:00:00.000Z')).toBe(true);
  });

  it.each(['-'.repeat(36), 'a'.repeat(36), `${U}0`, '', 5, null])('validation: %p is not a uuid', (v) => {
    expect(isCursorUuid(v)).toBe(false);
  });

  it.each(['0000-01-01T00:00:00.000Z', '-271821-04-20T00:00:00.000Z', '+275760-09-13T00:00:00.000Z', '1969-12-31T23:59:59.999Z', '2026-12-01', 'nope', '2026-02-30T00:00:00.000Z', 5, null])(
    'validation: %p is not a cursor timestamp',
    (v) => {
      expect(isCursorTimestamp(v)).toBe(false);
    },
  );

  it('negative: a 36-dash id in a cursor → cursor rule through parseCursorOf', () => {
    const raw = encodeCursor({ at: '2026-12-01T10:00:00.000Z', id: '-'.repeat(36) });
    expect(fieldsOf(() => parseCursorOf(raw, (k) => isCursorTimestamp(k.at) && isCursorUuid(k.id)))).toEqual([
      { field: 'cursor', rule: 'cursor', params: {} },
    ]);
  });
});
