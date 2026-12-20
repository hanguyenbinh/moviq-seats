import { UnitOfWork } from '../../shared/application/unit-of-work';
import { DomainError } from '../../shared/domain/domain-error';
import { Audit } from '../application/audit';
import { CsvExportPort, CsvLabels, CsvOut, CsvSpec } from '../application/csv';
import en from './csv-headers.en.json';
import vi from './csv-headers.vi.json';

export interface CsvExportSettings {
  /** Whole-export deadline (R§13: 120 s). */
  deadlineMs: number;
  /** Rows per batch (R§13: 1,000). */
  batch: number;
  /** Largest export (R§13: 50,000 rows); the probe asks for `maxRows + 1`. */
  maxRows: number;
}

/** Header rows and labels per `?lang` (US12). */
const HEADERS: Record<'en' | 'vi', { labels: { deleted: string } } & Record<CsvSpec<unknown>['table'], string[]>> = { en, vi };

const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV cell (R§13): a leading `'` defuses formulas; cells with `,` `"` CR or LF are quoted with doubled quotes. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const line = (cells: string[]): string => `${cells.map(csvCell).join(',')}\r\n`;

export interface CsvLogger {
  warn(obj: object, msg: string): void;
}

class Cut extends Error {
  constructor(readonly why: 'client' | 'deadline') {
    super(`csv export cut: ${why === 'client' ? 'client closed the socket' : 'deadline'}`);
    this.name = 'CsvCut';
  }
}

/**
 * CSV export (R§13): read-pool snapshot (no idle-in-transaction timeout on that pool), probe `LIMIT maxRows + 1` before any
 * header (→ 413), the `EXPORT` audit row in its own tx before the first byte, batches by offset in the same snapshot,
 * backpressure on the response, a last `#END,<rows>` row. A closed socket or the deadline throws inside the snapshot: it rolls
 * back, the connection returns to the pool and the response is destroyed.
 */
export class CsvExport implements CsvExportPort {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly audit: Audit,
    private readonly settings: CsvExportSettings,
    private readonly logger: CsvLogger = { warn: () => undefined },
  ) {}

  async stream<Row>(out: CsvOut, spec: CsvSpec<Row>): Promise<void> {
    const { columns, labels } = this.labelsOf(spec);
    const ac = new AbortController();
    const onClose = () => ac.abort(new Cut('client'));
    out.once('close', onClose);
    if (out.destroyed) onClose();
    const timer = setTimeout(() => ac.abort(new Cut('deadline')), this.settings.deadlineMs);
    const drained = (): Promise<void> =>
      new Promise((resolve, reject) => {
        const abort = () => {
          out.off('drain', ok);
          reject(ac.signal.reason);
        };
        const ok = () => {
          ac.signal.removeEventListener('abort', abort);
          resolve();
        };
        if (ac.signal.aborted) return reject(ac.signal.reason);
        out.once('drain', ok);
        ac.signal.addEventListener('abort', abort, { once: true });
      });
    const write = async (chunk: string): Promise<void> => {
      ac.signal.throwIfAborted();
      if (!out.write(chunk)) await drained();
    };
    try {
      await this.uow.readSnapshot(async (scope) => {
        if ((await spec.probe(scope, this.settings.maxRows + 1)) > this.settings.maxRows) {
          throw new DomainError('EXPORT_TOO_LARGE');
        }
        // Own short write-pool tx: a cut download is still audited (R§13).
        await this.uow.write((tx) => this.audit.record(tx, spec.audit));
        out.statusCode = 200;
        out.setHeader('Content-Type', 'text/csv; charset=utf-8');
        out.setHeader('Content-Disposition', `attachment; filename="${spec.fileName}"`);
        out.setHeader('Cache-Control', 'no-store');
        await write(`\uFEFF${line(columns)}`);
        let rows = 0;
        for (let offset = 0; ; offset += this.settings.batch) {
          ac.signal.throwIfAborted();
          const batch = await spec.slice(scope, offset, this.settings.batch);
          for (const row of batch) await write(line(spec.cells(row, labels)));
          rows += batch.length;
          if (batch.length < this.settings.batch) break;
        }
        await write(`#END,${rows}\r\n`);
        out.end();
      });
    } catch (e) {
      if (!out.headersSent) {
        // The deadline hit before any byte: the answer is a retryable 503, not a generic 500 (no contract code names an
        // export timeout; BUSY_RETRY is the store-timeout answer of R§4). A gone client is the caller's cut (no answer possible).
        if (e instanceof Cut && e.why === 'deadline') throw new DomainError('BUSY_RETRY');
        throw e;
      }
      // Past the first byte the status is sent: the only honest answer left is a cut connection. A client that left is
      // routine; anything else is logged, since nothing else will say why the file ends without `#END`.
      if (!(e instanceof Cut && e.why === 'client')) this.logger.warn({ err: e, table: spec.table }, 'csv export cut after the first byte');
      out.destroy();
    } finally {
      clearTimeout(timer);
      out.off('close', onClose);
    }
  }

  private labelsOf<Row>(spec: CsvSpec<Row>): { columns: string[]; labels: CsvLabels } {
    const h = HEADERS[spec.lang];
    return { columns: h[spec.table], labels: { columns: h[spec.table], deleted: h.labels.deleted } };
  }
}
