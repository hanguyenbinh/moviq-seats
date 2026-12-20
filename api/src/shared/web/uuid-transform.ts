import { Transform } from 'class-transformer';

const lower = (v: unknown): unknown => (typeof v === 'string' ? v.toLowerCase() : v);

/** A uuid (or array of uuids) in a body: stored in its canonical lower-case form, before validation (cache, lock and admission keys). */
export const CanonicalUuid = (): PropertyDecorator =>
  Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value.map(lower) : lower(value)));
