import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '../domain/domain-error';
import { ERROR_STATUS, ErrorCode } from '../domain/error-code';
import { isBusyDbError } from '../application/transient-errors';
import { SeatsRequestFields } from './request';

export interface ErrorBody {
  code: string;
  message: string;
  params: Record<string, unknown>;
  fields?: DomainError['fields'];
  requestId: string;
}

const STATUS_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  503: 'BUSY_RETRY',
};

/** Turns any thrown value into a DomainError (R§3 step 9). Unknown errors → INTERNAL. */
export function toDomainError(e: unknown): DomainError {
  if (e instanceof DomainError) return e;
  if (isBusyDbError(e)) return new DomainError('BUSY_RETRY');
  if (e instanceof HttpException) return new DomainError(STATUS_CODE[e.getStatus()] ?? 'INTERNAL');
  return new DomainError('INTERNAL');
}

const messageOf = (code: string): string => code.toLowerCase().replace(/_/g, ' ');

/** Writes the error body and headers of contracts/api.md §Errors (also used by middleware errors). */
export function writeError(req: Request & Partial<SeatsRequestFields>, res: Response, err: DomainError): void {
  const status = ERROR_STATUS[err.code];
  if (err.code === 'BUSY_RETRY' || err.code === 'IDEMPOTENCY_IN_PROGRESS') res.setHeader('Retry-After', '1');
  if ((err.code === 'RATE_LIMITED' || err.code === 'TOO_MANY_ATTEMPTS') && typeof err.params.retryAfter === 'number') {
    res.setHeader('Retry-After', String(err.params.retryAfter));
  }
  const body: ErrorBody = {
    code: err.code,
    message: messageOf(err.code),
    params: err.params,
    requestId: req.requestId ?? '',
  };
  if (err.fields) body.fields = err.fields;
  res.status(status).json(body);
}

/**
 * Maps every error to `{code, message, params, fields?, requestId}` with the status of contracts/api.md §Error codes;
 * DB busy errors (acquire timeout, 55P03, 57014, 40P01) → 503 BUSY_RETRY + Retry-After: 1 (R§3; T028).
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & SeatsRequestFields>();
    const res = http.getResponse<Response>();
    const err = toDomainError(exception);
    if (err.code === 'INTERNAL' || err.code === 'BUSY_RETRY') {
      this.logger.error({ err: exception, requestId: req.requestId }, `request failed: ${err.code}`);
    }
    if (res.headersSent) return;
    writeError(req, res, err);
  }
}
