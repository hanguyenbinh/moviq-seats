import type { Writable } from 'node:stream';
import { ReadScope } from '../../shared/application/unit-of-work';
import { AuditEntry } from './audit';

/** The HTTP response of a CSV download, seen as a plain stream (the controller passes Express's `Response`). */
export interface CsvOut extends Writable {
  statusCode: number;
  readonly headersSent: boolean;
  setHeader(name: string, value: string): unknown;
}

/** Texts of a CSV that depend on `?lang` (headers and labels, R§13, R§15). */
export interface CsvLabels {
  columns: string[];
  /** The localized "Deleted user" label for a deleted user's name. */
  deleted: string;
}

/** What one export is: how to count, page and print its rows, and its `EXPORT` audit row (R§13). */
export interface CsvSpec<Row> {
  /** Key of the header list in `csv-headers.<lang>.json`. */
  table: 'users' | 'events' | 'registrations';
  lang: 'en' | 'vi';
  fileName: string;
  /** Rows matching the filters, at most `limit`, read in the export snapshot (`LIMIT 50001` probe). */
  probe(scope: ReadScope, limit: number): Promise<number>;
  /** One batch of at most `limit` rows from `offset`, same order every call. */
  slice(scope: ReadScope, offset: number, limit: number): Promise<Row[]>;
  cells(row: Row, labels: CsvLabels): string[];
  /** The `EXPORT` audit row, written in its own tx before the first byte. */
  audit: AuditEntry;
}

export interface CsvExportPort {
  /**
   * Streams the file. Before the first byte: `EXPORT_TOO_LARGE` (413) over 50,000 rows. After it, a closed socket or the
   * 120 s deadline rolls the snapshot back, releases the connection and destroys the response (the file has no `#END` row).
   */
  stream<Row>(out: CsvOut, spec: CsvSpec<Row>): Promise<void>;
}
