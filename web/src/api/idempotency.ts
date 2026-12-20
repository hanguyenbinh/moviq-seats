/**
 * A fresh Idempotency-Key (1–255 visible ASCII, contracts/api.md). `crypto.randomUUID` exists only in secure contexts
 * (https / localhost) and may throw; then a v4 UUID is built from `getRandomValues`, and last from `Math.random`
 * (a key only has to be unique per intent, not secret).
 */
export function newIdempotencyKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    const bytes = new Uint8Array(16);
    try {
      crypto.getRandomValues(bytes);
    } catch {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
}
