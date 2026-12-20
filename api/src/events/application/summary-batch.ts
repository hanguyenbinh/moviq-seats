import { EventSummary } from './event-presenter';

interface Fetched {
  ids: Set<string>;
  rows: Map<string, EventSummary>;
}

/**
 * Coalesces the summary loads of one page into one DB read (R§9). Each id goes through the cache's own per-key
 * cache-aside (`EventCachePort.summary`, so floor, version and refill guards stay in force); only its `load` is shared:
 * the read starts once every id has either been answered by the cache or asked for its load, with the ids that asked.
 * A load that comes later (a stale-while-revalidate refill, an id not in the batch) reads that one id on its own.
 */
export class SummaryBatch {
  private readonly wanted = new Set<string>();
  private readonly settled = new Set<string>();
  private open!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.open = resolve;
  });
  private fetched: Promise<Fetched> | undefined;

  constructor(
    private readonly total: number,
    private readonly readMany: (ids: string[]) => Promise<Map<string, EventSummary>>,
    private readonly readOne: (id: string) => Promise<EventSummary | null>,
  ) {
    if (total === 0) this.open();
  }

  /** The cache answered `id` (hit, negative cache) or asked for its load: it no longer holds the batch back. */
  settle(id: string): void {
    this.settled.add(id);
    if (this.settled.size >= this.total) this.open();
  }

  /** The `load` of `id`: its row from the shared read. */
  load(id: string): Promise<EventSummary | null> {
    this.wanted.add(id);
    this.fetched ??= this.gate.then(async () => {
      const ids = [...this.wanted];
      return { ids: new Set(ids), rows: await this.readMany(ids) };
    });
    this.settle(id);
    return this.fetched.then(({ ids, rows }) => (ids.has(id) ? (rows.get(id) ?? null) : this.readOne(id)));
  }
}
