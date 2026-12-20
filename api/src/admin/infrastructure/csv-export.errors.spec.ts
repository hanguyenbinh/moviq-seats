import { FakeIds, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeAuditRepository } from '../../../test/support/fakes/admin';
import { FakeCsvOut } from '../../../test/support/fakes/csv';
import { NO_HOOKS } from '../../shared/application/hooks';
import { DomainError } from '../../shared/domain/domain-error';
import { Audit } from '../application/audit';
import { CsvSpec } from '../application/csv';
import { CsvExport } from './csv-export';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Review B8: how a cut export is answered and logged (R§13). */
describe('CsvExport error paths', () => {
  let warns: Array<{ obj: Record<string, unknown>; msg: string }>;
  let audit: FakeAuditRepository;
  const exporter = (deadlineMs: number) =>
    new CsvExport(new FakeUnitOfWork(), new Audit(audit, new FakeIds(), NO_HOOKS), { deadlineMs, batch: 1000, maxRows: 50000 }, {
      warn: (obj, msg) => void warns.push({ obj: obj as Record<string, unknown>, msg }),
    });
  const spec = (over: Partial<CsvSpec<string[]>> = {}): CsvSpec<string[]> => ({
    table: 'users',
    lang: 'en',
    fileName: 'users.csv',
    probe: async () => 1,
    slice: async () => [['a']],
    cells: (r) => r,
    audit: { actorId: 'a1', action: 'EXPORT', targetType: 'users', targetId: null, after: { filters: {} }, requestId: 'req-1' },
    ...over,
  });

  beforeEach(() => {
    warns = [];
    audit = new FakeAuditRepository();
  });

  it('negative: the deadline passes before the first byte → 503 BUSY_RETRY (not a generic 500), nothing sent', async () => {
    const out = new FakeCsvOut();
    const slowProbe = spec({
      probe: async () => {
        await sleep(60);
        return 1;
      },
    });
    const err = await exporter(20).stream(out, slowProbe).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('BUSY_RETRY');
    expect(out.text()).toBe('');
  });

  it('negative: an error after the first byte is logged (warn with err) before the response is destroyed', async () => {
    const out = new FakeCsvOut();
    const boom = new Error('db down');
    await exporter(120000).stream(
      out,
      spec({
        slice: async () => {
          throw boom;
        },
      }),
    );
    expect(out.destroyed).toBe(true);
    expect(warns).toHaveLength(1);
    expect(warns[0].obj.err).toBe(boom);
    expect(warns[0].msg).toMatch(/csv export/i);
  });

  it('edge: a client that closes the socket mid-download is routine, not a warning', async () => {
    const out = new FakeCsvOut(true);
    const run = exporter(120000).stream(out, spec());
    await sleep(20);
    out.destroy();
    await run;
    expect(out.destroyed).toBe(true);
    expect(warns).toHaveLength(0);
  });

  it('edge: a deadline after the first byte is logged and the response destroyed', async () => {
    const out = new FakeCsvOut(true);
    await exporter(30).stream(out, spec());
    expect(out.destroyed).toBe(true);
    expect(warns).toHaveLength(1);
    expect((warns[0].obj.err as Error).message).toMatch(/deadline/);
  });
});
