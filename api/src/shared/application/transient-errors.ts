/** Store errors that mean "busy, retry" (R§4): 503 BUSY_RETRY + Retry-After: 1. Used by the runner, the UoW and the filter. */
const BUSY_CODES = new Set(['55P03', '57014', '40P01']);

/** The SQLSTATE of a driver error, also when MikroORM wrapped it. */
export function pgCode(e: unknown): string | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const o = e as { code?: unknown; sqlState?: unknown; previous?: unknown };
  if (typeof o.code === 'string') return o.code;
  if (typeof o.sqlState === 'string') return o.sqlState;
  return o.previous ? pgCode(o.previous) : undefined;
}

export function isAcquireTimeout(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.name === 'KnexTimeoutError' || /Timeout acquiring a connection/i.test(e.message);
}

export function isBusyDbError(e: unknown): boolean {
  const code = pgCode(e);
  return (code !== undefined && BUSY_CODES.has(code)) || isAcquireTimeout(e);
}

export const isDeadlock = (e: unknown): boolean => pgCode(e) === '40P01';
