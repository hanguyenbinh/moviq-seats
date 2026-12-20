import { FakeIds, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeAuditRepository } from '../../../test/support/fakes/admin';
import { FakeCsvOut } from '../../../test/support/fakes/csv';
import { Audit } from '../application/audit';
import { CsvSpec } from '../application/csv';
import { NO_HOOKS } from '../../shared/application/hooks';
import { CsvExport } from './csv-export';

/** T100: the two abort paths of the CSV stream that `csv-export.spec.ts` does not reach (R§13: closed socket, deadline). */
describe('CsvExport abort paths', () => {
  let uow: FakeUnitOfWork;
  let audit: FakeAuditRepository;
  let exporter: CsvExport;
  const spec = (rows: string[][]): CsvSpec<string[]> => ({
    table: 'users',
    lang: 'en',
    fileName: 'users.csv',
    probe: async (_s, limit) => Math.min(rows.length, limit),
    slice: async (_s, offset, limit) => rows.slice(offset, offset + limit),
    cells: (r) => r,
    audit: { actorId: 'a1', action: 'EXPORT', targetType: 'users', targetId: null, after: { filters: {} }, requestId: 'req-1' },
  });

  beforeEach(() => {
    uow = new FakeUnitOfWork();
    audit = new FakeAuditRepository();
    exporter = new CsvExport(uow, new Audit(audit, new FakeIds(), NO_HOOKS), { deadlineMs: 120000, batch: 1000, maxRows: 50000 });
  });

  it('negative: a response that is already destroyed when the export starts → nothing is sent, the cut reaches the caller, no #END; the audit row stays', async () => {
    const out = new FakeCsvOut();
    out.destroy();
    // Nothing was sent yet, so the cut reaches the caller (the socket is gone: Nest has nobody to answer).
    await expect(exporter.stream(out, spec([['a']]))).rejects.toThrow('client closed the socket');
    expect(out.text()).toBe('');
    expect(audit.rows).toHaveLength(1);
  });

  it('negative: the socket closes inside a write that asks to wait for "drain" → the wait ends at once, no #END', async () => {
    const out = new FakeCsvOut();
    // A write that answers "wait" and, in the same tick, loses the client (before the exporter starts waiting).
    const write = out.write.bind(out);
    out.write = ((chunk: string) => {
      write(chunk);
      out.emit('close');
      return false;
    }) as typeof out.write;
    const snapshot = jest.spyOn(uow, 'readSnapshot');
    await exporter.stream(out, spec([['a'], ['b']]));
    await expect(snapshot.mock.results[0].value).rejects.toThrow();
    expect(out.text()).not.toContain('#END');
  });
});
