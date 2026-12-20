import { FakeIds, FakeUnitOfWork } from '../../../test/support/fakes';
import { FakeAuditRepository } from '../../../test/support/fakes/admin';
import { FakeCsvOut } from '../../../test/support/fakes/csv';
import { Audit } from '../application/audit';
import { CsvSpec } from '../application/csv';
import { NO_HOOKS } from '../../shared/application/hooks';
import { CsvExport, csvCell } from './csv-export';

/** T100: the CSV stream (R§13): BOM, escaping, probe, batches of 1,000, `#END` row, own audit tx, abort paths. */
describe('csvCell', () => {
  it('quotes cells with a comma, quote, CR or LF and doubles quotes', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('a\rb')).toBe('"a\rb"');
  });

  it('prefixes a quote to cells that start with = + - @ tab or CR (formula injection)', () => {
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe('"\'\rx"');
    expect(csvCell('=a,b')).toBe('"\'=a,b"');
  });
});

describe('CsvExport', () => {
  let uow: FakeUnitOfWork;
  let audit: FakeAuditRepository;
  let exporter: CsvExport;
  const spec = (rows: string[][], over: Partial<CsvSpec<string[]>> = {}): CsvSpec<string[]> => ({
    table: 'users',
    lang: 'en',
    fileName: 'users.csv',
    probe: async (_s, limit) => Math.min(rows.length, limit),
    slice: async (_s, offset, limit) => rows.slice(offset, offset + limit),
    cells: (r) => r,
    audit: { actorId: 'a1', action: 'EXPORT', targetType: 'users', targetId: null, after: { filters: {} }, requestId: 'req-1' },
    ...over,
  });

  beforeEach(() => {
    uow = new FakeUnitOfWork();
    audit = new FakeAuditRepository();
    exporter = new CsvExport(uow, new Audit(audit, new FakeIds(), NO_HOOKS), { deadlineMs: 120000, batch: 1000, maxRows: 50000 });
  });

  it('happy: 200, BOM, localized header row, escaped rows, last row #END,<rows>; no-store; attachment', async () => {
    const out = new FakeCsvOut();
    await exporter.stream(out, spec([['u1', 'Lan, "B"', 'x@y.co', 'USER', 'ACTIVE', '2026-12-19T10:00:00.000Z']]));
    expect(out.statusCode).toBe(200);
    expect(out.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(out.headers['content-disposition']).toBe('attachment; filename="users.csv"');
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.text()).toBe(
      '\uFEFFID,Name,Email,Role,Status,Created at\r\n' + 'u1,"Lan, ""B""",x@y.co,USER,ACTIVE,2026-12-19T10:00:00.000Z\r\n' + '#END,1\r\n',
    );
    expect(out.writableEnded).toBe(true);
  });

  it('happy: the EXPORT audit row is written in its own tx before the first byte', async () => {
    const out = new FakeCsvOut();
    let auditedBeforeFirstByte = false;
    const first = out.write.bind(out);
    out.write = ((chunk: string) => {
      auditedBeforeFirstByte ||= audit.rows.length === 1;
      return first(chunk);
    }) as typeof out.write;
    await exporter.stream(out, spec([['a']]));
    expect(auditedBeforeFirstByte).toBe(true);
    expect(audit.rows).toEqual([expect.objectContaining({ action: 'EXPORT', targetType: 'users', actorId: 'a1', requestId: 'req-1' })]);
    expect(uow.commits).toBe(1);
  });

  it('happy: reads batches of 1,000 by offset in one snapshot; the row count is in #END', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => [`r${i}`]);
    const offsets: number[] = [];
    const out = new FakeCsvOut();
    await exporter.stream(out, spec(rows, { slice: async (_s, offset, limit) => (offsets.push(offset), rows.slice(offset, offset + limit)) }));
    expect(offsets).toEqual([0, 1000, 2000]);
    expect(out.text().endsWith('#END,2500\r\n')).toBe(true);
  });

  it('edge: an exact multiple of the batch asks once more and ends on the empty batch', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [`r${i}`]);
    const out = new FakeCsvOut();
    await exporter.stream(out, spec(rows));
    expect(out.text().endsWith('#END,1000\r\n')).toBe(true);
  });

  it('edge: no rows → header and #END,0; lang vi prints the Vietnamese headers (T133)', async () => {
    const out = new FakeCsvOut();
    await exporter.stream(out, spec([], { lang: 'vi' }));
    expect(out.text()).toBe('\uFEFFID,Tên,Email,Vai trò,Trạng thái,Ngày tạo\r\n#END,0\r\n');
  });

  it('negative: more than 50,000 rows → EXPORT_TOO_LARGE before any header or byte, no audit row', async () => {
    const out = new FakeCsvOut();
    const probes: number[] = [];
    await expect(exporter.stream(out, spec([], { probe: async (_s, limit) => (probes.push(limit), 50001) }))).rejects.toMatchObject({
      code: 'EXPORT_TOO_LARGE',
    });
    expect(probes).toEqual([50001]);
    expect(out.statusCode).toBe(0);
    expect(out.headersSent).toBe(false);
    expect(audit.rows).toEqual([]);
  });

  it('negative: the client closes the socket while the server waits to write → snapshot rolled back, no #END, audit row stays', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => [`r${i}`]);
    const out = new FakeCsvOut(true);
    const snapshot = jest.spyOn(uow, 'readSnapshot');
    const done = exporter.stream(out, spec(rows));
    await new Promise((r) => setTimeout(r, 20));
    out.destroy();
    await done;
    await expect(snapshot.mock.results[0].value).rejects.toThrow();
    expect(out.text()).not.toContain('#END');
    expect(audit.rows).toHaveLength(1);
  });

  it('negative: the 120 s deadline (here 30 ms) ends a stalled download the same way', async () => {
    const short = new CsvExport(uow, new Audit(audit, new FakeIds(), NO_HOOKS), { deadlineMs: 30, batch: 1000, maxRows: 50000 });
    const out = new FakeCsvOut(true);
    const snapshot = jest.spyOn(uow, 'readSnapshot');
    await short.stream(out, spec([['a'], ['b']]));
    await expect(snapshot.mock.results[0].value).rejects.toThrow();
    expect(out.destroyed).toBe(true);
    expect(out.text()).not.toContain('#END');
  });

  it('negative: a failure while reading rows after the first byte destroys the response (a cut file has no #END)', async () => {
    const out = new FakeCsvOut();
    await exporter.stream(out, spec([['a']], { slice: async () => { throw new Error('db down'); } }));
    expect(out.destroyed).toBe(true);
    expect(out.text()).not.toContain('#END');
  });

  it('negative: a failure before the first byte (probe) reaches the caller as it is', async () => {
    const out = new FakeCsvOut();
    await expect(exporter.stream(out, spec([], { probe: async () => { throw new Error('db down'); } }))).rejects.toThrow('db down');
  });
});
