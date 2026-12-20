import { isCursorUuid, parseCursorOf, parseLimit } from '../../shared/web/list-params';
import { isTimeZone } from '../application/day-bounds';
import {
  AUDIT_ACTIONS,
  AuditFilters,
  AuditKey,
  DELIVERY_STATUSES,
  DeliveryFilters,
  DeliveryKey,
} from '../application/ops-reads';
import { date, fail, oneOf, text } from './user-list-params';
import type { RawQuery } from './user-list-params';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTBOX_ID = /^\d{1,18}$/;

/** `?tz=` of the dashboard: an IANA zone name, default `UTC` (R§13). */
export function parseTz(raw: RawQuery): string {
  const tz = text(raw, 'tz');
  if (tz === undefined) return 'UTC';
  if (!isTimeZone(tz)) throw fail('tz', 'oneOf', { values: ['IANA time zone name'] });
  return tz;
}

/** `GET /admin/outbox?status&consumer&type&from&to&cursor&limit` (contracts/api.md §Admin; R§12). */
export function parseDeliveryList(raw: RawQuery): { filters: DeliveryFilters; after: DeliveryKey | undefined; limit: number } {
  const filters: DeliveryFilters = {};
  const status = oneOf(raw, 'status', DELIVERY_STATUSES);
  if (status) filters.status = status;
  const consumer = text(raw, 'consumer');
  if (consumer !== undefined) filters.consumer = consumer;
  const type = text(raw, 'type');
  if (type !== undefined) filters.type = type;
  const from = date(raw, 'from');
  if (from) filters.from = from;
  const to = date(raw, 'to');
  if (to) filters.to = to;
  const after = parseCursorOf<DeliveryKey>(text(raw, 'cursor'), (k) => typeof k.outboxId === 'string' && OUTBOX_ID.test(k.outboxId) && typeof k.consumer === 'string');
  return { filters, after, limit: parseLimit(text(raw, 'limit')) };
}

/** `GET /admin/audit?actorId&action&targetType&targetId&from&to&cursor&limit` (contracts/api.md §Admin; R§12). */
export function parseAuditList(raw: RawQuery): { filters: AuditFilters; after: AuditKey | undefined; limit: number } {
  const filters: AuditFilters = {};
  const actorId = text(raw, 'actorId');
  if (actorId !== undefined) {
    if (!UUID.test(actorId)) throw fail('actorId', 'uuid');
    filters.actorId = actorId;
  }
  const action = oneOf(raw, 'action', AUDIT_ACTIONS);
  if (action) filters.action = action;
  const targetType = text(raw, 'targetType');
  if (targetType !== undefined) filters.targetType = targetType;
  const targetId = text(raw, 'targetId');
  if (targetId !== undefined) filters.targetId = targetId;
  const from = date(raw, 'from');
  if (from) filters.from = from;
  const to = date(raw, 'to');
  if (to) filters.to = to;
  const after = parseCursorOf<AuditKey>(text(raw, 'cursor'), (k) => isCursorUuid(k.id));
  return { filters, after, limit: parseLimit(text(raw, 'limit')) };
}
