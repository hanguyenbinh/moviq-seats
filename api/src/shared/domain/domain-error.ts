import { ErrorCode } from './error-code';
import { ValidationRule } from './validation-rule';

export interface FieldError {
  field: string;
  rule: ValidationRule;
  params?: Record<string, unknown>;
}

/** A refusal the client can act on; mapped to its status by HttpErrorFilter (contracts/api.md §Error codes). */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly params: Record<string, unknown> = {},
    readonly fields?: FieldError[],
  ) {
    super(code);
    this.name = 'DomainError';
  }
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;
