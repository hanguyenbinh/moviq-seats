import type { Params } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import { SeatsRequestFields } from './request';

/** Fields pino never logs (R§10). */
export const REDACT = [
  'req.headers.authorization',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'req.body.temporaryPassword',
  'req.query.q',
];

/** Emails in URLs are masked in logs (R§10). */
export const maskEmails = (url: string): string => url.replace(/[^/?&=\s]+(@|%40)[^/?&=\s]+/g, '<redacted>');

/** nestjs-pino options: request id = the server-generated id (T037). */
export function loggerParams(level: string): Params {
  return {
    pinoHttp: {
      level,
      redact: { paths: REDACT, censor: '<redacted>' },
      genReqId: (req: IncomingMessage) => (req as IncomingMessage & Partial<SeatsRequestFields>).requestId ?? '',
      serializers: {
        req: (req: { method: string; url: string; id: string }) => ({ id: req.id, method: req.method, url: maskEmails(req.url) }),
      },
    },
  };
}
