/** Circuit breaker of R§9: opens after 5 failures in 10 s, half-open after 5 s; closing calls `onClose`. */
export class Breaker {
  private failures: number[] = [];
  private openedAt: number | undefined;

  constructor(
    private readonly onClose: () => void,
    private readonly threshold = 5,
    private readonly windowMs = 10000,
    private readonly halfOpenMs = 5000,
  ) {}

  get open(): boolean {
    return this.openedAt !== undefined;
  }

  canTry(now: number): boolean {
    return this.openedAt === undefined || now - this.openedAt >= this.halfOpenMs;
  }

  success(): void {
    if (this.openedAt !== undefined) {
      this.openedAt = undefined;
      this.failures = [];
      this.onClose();
    }
  }

  failure(now: number): void {
    this.failures = this.failures.filter((t) => now - t < this.windowMs);
    this.failures.push(now);
    if (this.openedAt !== undefined || this.failures.length >= this.threshold) this.openedAt = now;
  }
}
