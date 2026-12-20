import { INestApplication } from '@nestjs/common';
import { json, NextFunction, Request, Response } from 'express';
import { v7 as uuidv7 } from 'uuid';
import { DomainError } from '../domain/domain-error';
import { HttpErrorFilter, writeError } from './error.filter';
import { SeatsRequestFields } from './request';
import { SeatsValidationPipe } from './validation.pipe';

export const BODY_LIMIT = '100kb';

/** Server-generated request id (UUIDv7); a client X-Request-Id is ignored (R§3 step 9). */
export function requestIdMiddleware(req: Request & Partial<SeatsRequestFields>, res: Response, next: NextFunction): void {
  req.requestId = uuidv7();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** JSON body parser, 100 kB; parser errors answer here with the error body (413 / 400 malformed JSON). */
export function jsonBodyMiddleware(): (req: Request, res: Response, next: NextFunction) => void {
  const parse = json({ limit: BODY_LIMIT });
  return (req, res, next) =>
    parse(req, res, (err?: unknown) => {
      if (!err) return next();
      const type = (err as { type?: string }).type;
      const e =
        type === 'entity.too.large'
          ? new DomainError('PAYLOAD_TOO_LARGE')
          : new DomainError('VALIDATION_FAILED', {}, [{ field: 'body', rule: 'malformedJson', params: {} }]);
      writeError(req as Request & Partial<SeatsRequestFields>, res, e);
    });
}

/**
 * Request id (server UUIDv7, header X-Request-Id), JSON body limit 100 kB, HttpErrorFilter, SeatsValidationPipe,
 * unknown route → 404 NOT_FOUND. Used by configureApp and by web unit specs (R§3, R§12; T028/T030).
 */
export function applyHttpBasics(app: INestApplication): void {
  app.use(requestIdMiddleware);
  app.use(jsonBodyMiddleware());
  app.useGlobalFilters(new HttpErrorFilter());
  app.useGlobalPipes(new SeatsValidationPipe());
}
