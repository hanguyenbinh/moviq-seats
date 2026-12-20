import { AdminEventsWorld } from '../../../../test/support/fakes/admin';
import { DomainError } from '../../../shared/domain/domain-error';
import { BulkCancelEventsUseCase } from './bulk-cancel-events.use-case';
import { BulkRemoveRegistrationsUseCase } from './bulk-remove-registrations.use-case';
import { CancelEventUseCase } from './cancel-event.use-case';
import { RemoveRegistrationUseCase } from './remove-registration.use-case';

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as DomainError).code;
  }
  return 'none';
};

/** T089 / T099: bulk items run the single use case; each item answers what the single route answers (R§5, CT-30). */
describe('bulk event use cases', () => {
  let w: AdminEventsWorld;
  const ctx = () => ({ actor: w.actor, requestId: 'req-1' });

  beforeEach(() => {
    w = new AdminEventsWorld();
    w.event('e1', { capacity: 1, confirmedCount: 1, waitlistCount: 1, nextSeq: 3 });
    w.reg('r1', 'u1', 'CONFIRMED', 1);
    w.reg('w1', 'u2', 'WAITLISTED', 2);
  });

  describe('BulkCancelEventsUseCase', () => {
    let bulk: BulkCancelEventsUseCase;
    beforeEach(() => {
      bulk = new BulkCancelEventsUseCase(new CancelEventUseCase(w.uow, w.events, w.regs, w.outbox, w.audit, w.cache, w.clock));
    });

    it('happy: an item cancels the event in its own tx and answers 200 with the id; one audit row per item', async () => {
      const item = bulk.item(ctx());
      expect(await w.uow.write((tx) => item('e1', tx))).toEqual({ status: 200, stored: { id: 'e1' } });
      expect(w.events.rows.get('e1')?.status).toBe('CANCELLED');
      expect(w.auditRepo.actions()).toEqual(['EVENT_CANCEL']);
    });

    it('negative: a cancelled event → EVENT_CANCELLED, a started one → EVENT_STARTED, unknown → NOT_FOUND (what the single route answers)', async () => {
      w.event('c', { status: 'CANCELLED' });
      w.event('s', { startsAt: new Date('2026-12-19T10:00:00Z') });
      const item = bulk.item(ctx());
      expect(await codeOf(w.uow.write((tx) => item('c', tx)))).toBe('EVENT_CANCELLED');
      expect(await codeOf(w.uow.write((tx) => item('s', tx)))).toBe('EVENT_STARTED');
      expect(await codeOf(w.uow.write((tx) => item('nope', tx)))).toBe('NOT_FOUND');
    });
  });

  describe('BulkRemoveRegistrationsUseCase', () => {
    let bulk: BulkRemoveRegistrationsUseCase;
    beforeEach(() => {
      bulk = new BulkRemoveRegistrationsUseCase(new RemoveRegistrationUseCase(w.freeSeat, w.regs, w.audit));
    });

    it('happy: an item removes the registration of the path event and answers 200 with its id', async () => {
      const item = bulk.item('e1', ctx());
      expect(await w.uow.write((tx) => item('r1', tx))).toEqual({ status: 200, stored: { id: 'r1' } });
      expect(w.regs.rows.get('r1')?.status).toBe('CANCELLED');
      expect(w.auditRepo.actions()).toEqual(['REGISTRATION_REMOVE']);
    });

    it("CT-30: a CANCELLED row → NOT_SIGNED_UP; another event's row → NOT_FOUND; the path event scopes every item", async () => {
      w.event('e2');
      w.reg('x1', 'u9', 'CONFIRMED', 1, 'e2');
      w.reg('c1', 'u3', 'CANCELLED', 9);
      const item = bulk.item('e1', ctx());
      expect(await codeOf(w.uow.write((tx) => item('c1', tx)))).toBe('NOT_SIGNED_UP');
      expect(await codeOf(w.uow.write((tx) => item('x1', tx)))).toBe('NOT_FOUND');
      expect(w.regs.rows.get('x1')?.status).toBe('CONFIRMED');
    });
  });
});
