/** Cache envelope of R§9: `floor` = lowest version a reader may serve; `v` = version of `data`. */
export interface Envelope<T = unknown> {
  e: number;
  floor: number;
  v?: number;
  raisedAt: number;
  data?: T;
}

export function parseEnvelope<T>(raw: string | null): Envelope<T> | null {
  if (!raw) return null;
  try {
    const env = JSON.parse(raw) as Envelope<T>;
    return typeof env.e === 'number' && typeof env.floor === 'number' ? env : null;
  } catch {
    return null;
  }
}
