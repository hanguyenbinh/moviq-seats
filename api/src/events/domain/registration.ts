export type RegistrationStatus = 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED';

export interface RegistrationState {
  id: string;
  eventId: string;
  userId: string;
  status: RegistrationStatus;
  seq: number;
  confirmedAt: Date | null;
  cancelledAt: Date | null;
  /** Set when the row is cancelled (data-model.md registration). */
  cancelledBy?: CancelledBy | null;
  cancelledByUserId?: string | null;
}

export type CancelledBy = 'SELF' | 'ADMIN' | 'EVENT_CANCELLED' | 'USER_DELETED';

/** Registration (data-model.md registration). */
export class Registration {
  private constructor(private state: RegistrationState) {}

  static restore(state: RegistrationState): Registration {
    return new Registration({ ...state });
  }

  snapshot(): RegistrationState {
    return { ...this.state };
  }

  /** CONFIRMED or WAITLISTED → CANCELLED (data-model.md registration state). */
  cancel(now: Date, by: CancelledBy, byUserId: string | null): void {
    if (this.state.status === 'CANCELLED') throw new Error('registration already cancelled');
    Object.assign(this.state, { status: 'CANCELLED', cancelledAt: now, cancelledBy: by, cancelledByUserId: byUserId });
  }

  /** WAITLISTED → CONFIRMED (promotion). */
  confirm(now: Date): void {
    if (this.state.status !== 'WAITLISTED') throw new Error('only a waitlisted row can be promoted');
    Object.assign(this.state, { status: 'CONFIRMED', confirmedAt: now });
  }
}
