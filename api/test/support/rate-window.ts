/**
 * The limiter counts in fixed windows aligned to the clock (`floor(Date.now() / windowMs)`, redis-store.ts). A burst
 * that crosses a window boundary splits across two windows and never reaches the limit, so a spec that counts up to a
 * limit starts its burst with at least `needMs` left in the current window.
 */
export async function freshWindow(windowMs = 60_000, needMs = 30_000): Promise<void> {
  const left = windowMs - (Date.now() % windowMs);
  if (left < needMs) await new Promise((r) => setTimeout(r, left + 50));
}
