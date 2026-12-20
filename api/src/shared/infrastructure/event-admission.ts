import { Admission } from '../application/idempotency-store';
import { DomainError } from '../domain/domain-error';

interface Gate {
  holders: number;
  queue: Array<{ grant: () => void }>;
}

/** Per-event FIFO semaphore, `holders` per key per instance, wait ≤ `waitMs` else 503 BUSY_RETRY (R§3 8b; T031). */
export class EventAdmission implements Admission {
  private readonly gates = new Map<string, Gate>();

  constructor(
    private readonly holders: number,
    private readonly waitMs: number,
  ) {}

  async acquire(eventId: string): Promise<() => void> {
    let gate = this.gates.get(eventId);
    if (!gate) {
      gate = { holders: 0, queue: [] };
      this.gates.set(eventId, gate);
    }
    const g = gate;
    if (g.holders < this.holders && g.queue.length === 0) {
      g.holders += 1;
      return this.releaser(eventId, g);
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter = {
        grant: () => {
          clearTimeout(timer);
          resolve(this.releaser(eventId, g));
        },
      };
      const timer = setTimeout(() => {
        g.queue = g.queue.filter((w) => w !== waiter);
        this.cleanup(eventId, g);
        reject(new DomainError('BUSY_RETRY'));
      }, this.waitMs);
      g.queue.push(waiter);
    });
  }

  private releaser(eventId: string, g: Gate): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = g.queue.shift();
      if (next) next.grant(); // the slot passes to the oldest waiter
      else {
        g.holders -= 1;
        this.cleanup(eventId, g);
      }
    };
  }

  private cleanup(eventId: string, g: Gate): void {
    if (g.holders === 0 && g.queue.length === 0) this.gates.delete(eventId);
  }
}
