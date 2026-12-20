import { DomainError } from '../domain/domain-error';

/** `If-Match: "3"` or `W/"3"` → 3; absent → undefined; bad → VALIDATION_FAILED (R§12; T028). */
export function parseIfMatch(header: string | undefined): number | undefined {
  if (header === undefined) return undefined;
  const m = /^(?:W\/)?"(\d{1,9})"$/.exec(header.trim());
  if (!m) throw new DomainError('VALIDATION_FAILED', {}, [{ field: 'If-Match', rule: 'integer', params: {} }]);
  return Number(m[1]);
}
