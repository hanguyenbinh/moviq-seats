/** A scheduled job (R§7 "Scheduled jobs"). The scheduler holds its `job_lease` row while `run` runs. */
export interface Job {
  readonly name: string;
  readonly intervalMs: number;
  /** `signal` aborts when the lease is lost; the job stops after its current tx. */
  run(signal: AbortSignal): Promise<void>;
}
