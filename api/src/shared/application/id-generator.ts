export interface IdGenerator {
  /** UUIDv7 (time-ordered). */
  next(): string;
}
