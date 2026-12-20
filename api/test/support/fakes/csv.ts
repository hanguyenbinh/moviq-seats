import { Writable } from 'node:stream';
import { CsvOut } from '../../../src/admin/application/csv';

/** A response that collects its chunks; `highWaterMark` 1 makes `write` return false until it is drained by hand. */
export class FakeCsvOut extends Writable implements CsvOut {
  statusCode = 0;
  chunks: string[] = [];
  headers: Record<string, string> = {};
  private sent = false;
  private stuck: (() => void) | undefined;
  constructor(private readonly stall = false) {
    super({ highWaterMark: stall ? 1 : 1024 * 1024 });
  }
  get headersSent(): boolean {
    return this.sent;
  }
  setHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null) => void): void {
    this.sent = true;
    this.chunks.push(chunk.toString('utf8'));
    if (this.stall) this.stuck = cb;
    else cb();
  }
  /** Lets the pending write finish (a client that reads again). */
  resume(): void {
    this.stuck?.();
    this.stuck = undefined;
  }
  text(): string {
    return this.chunks.join('');
  }
}
