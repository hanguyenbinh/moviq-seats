import { Injectable } from '@nestjs/common';
import { DomainError } from '../../domain/domain-error';

/** CSV export concurrency: 1 per instance; busy → DomainError RATE_LIMITED, Retry-After 30 (R§11; T036). */
@Injectable()
export class ExportSlot {
  private busy = false;

  acquire(): () => void {
    if (this.busy) throw new DomainError('RATE_LIMITED', { retryAfter: 30 });
    this.busy = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.busy = false;
    };
  }
}
