import { DomainError } from '../../shared/domain/domain-error';
import { encodeCursor } from '../../shared/web/list-params';
import { parseAuditList, parseDeliveryList, parseTz } from './ops-list-params';

const fieldOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    const d = e as DomainError;
    return `${d.code}:${d.fields?.[0]?.field}:${d.fields?.[0]?.rule}`;
  }
  return 'none';
};

describe('parseTz', () => {
  it('default UTC; a valid zone passes; a bad or repeated one is 400 on `tz`', () => {
    expect(parseTz({})).toBe('UTC');
    expect(parseTz({ tz: '' })).toBe('UTC');
    expect(parseTz({ tz: 'Asia/Ho_Chi_Minh' })).toBe('Asia/Ho_Chi_Minh');
    expect(fieldOf(() => parseTz({ tz: 'Mars/Base' }))).toBe('VALIDATION_FAILED:tz:oneOf');
    expect(fieldOf(() => parseTz({ tz: ['UTC', 'UTC'] }))).toBe('VALIDATION_FAILED:tz:string');
  });
});

describe('parseDeliveryList', () => {
  it('happy: no params → default limit 50, no filters', () => {
    expect(parseDeliveryList({})).toEqual({ filters: {}, after: undefined, limit: 50 });
  });

  it('happy: every filter, cursor and limit', () => {
    const cursor = encodeCursor({ outboxId: '12', consumer: 'notifications' });
    expect(parseDeliveryList({ status: 'dead', consumer: 'notifications', type: 'EventCreated', from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', cursor, limit: '10' })).toEqual({
      filters: { status: 'dead', consumer: 'notifications', type: 'EventCreated', from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') },
      after: { outboxId: '12', consumer: 'notifications' },
      limit: 10,
    });
  });

  it('validation: bad status, date, limit, cursor shape and cursor encoding → 400 on that field', () => {
    expect(fieldOf(() => parseDeliveryList({ status: 'weird' }))).toBe('VALIDATION_FAILED:status:oneOf');
    expect(fieldOf(() => parseDeliveryList({ from: 'yesterday' }))).toBe('VALIDATION_FAILED:from:dateTime');
    expect(fieldOf(() => parseDeliveryList({ limit: '101' }))).toBe('VALIDATION_FAILED:limit:max');
    expect(fieldOf(() => parseDeliveryList({ cursor: '!!' }))).toBe('VALIDATION_FAILED:cursor:cursor');
    expect(fieldOf(() => parseDeliveryList({ cursor: encodeCursor({ outboxId: 'x', consumer: 'n' }) }))).toBe('VALIDATION_FAILED:cursor:cursor');
    expect(fieldOf(() => parseDeliveryList({ cursor: encodeCursor({ outboxId: '1' }) }))).toBe('VALIDATION_FAILED:cursor:cursor');
  });
});

describe('parseAuditList', () => {
  const id = '0198a000-0000-7000-8000-000000000001';

  it('happy: no params → default limit 50', () => {
    expect(parseAuditList({})).toEqual({ filters: {}, after: undefined, limit: 50 });
  });

  it('happy: every filter and the cursor', () => {
    expect(parseAuditList({ actorId: id, action: 'USER_DELETE', targetType: 'user', targetId: 'u1', from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', cursor: encodeCursor({ id }), limit: '5' })).toEqual({
      filters: { actorId: id, action: 'USER_DELETE', targetType: 'user', targetId: 'u1', from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') },
      after: { id },
      limit: 5,
    });
  });

  it('validation: bad actorId, action, cursor key → 400 on that field', () => {
    expect(fieldOf(() => parseAuditList({ actorId: 'nope' }))).toBe('VALIDATION_FAILED:actorId:uuid');
    expect(fieldOf(() => parseAuditList({ action: 'DROP_TABLE' }))).toBe('VALIDATION_FAILED:action:oneOf');
    expect(fieldOf(() => parseAuditList({ cursor: encodeCursor({ id: 5 }) }))).toBe('VALIDATION_FAILED:cursor:cursor');
    expect(fieldOf(() => parseAuditList({ limit: '0' }))).toBe('VALIDATION_FAILED:limit:min');
  });
});
