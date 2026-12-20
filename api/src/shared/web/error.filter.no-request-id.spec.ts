import type { Request, Response } from 'express';
import { DomainError } from '../domain/domain-error';
import { writeError } from './error.filter';

/** A middleware error can come before the request id is set (R§3): the body still carries `requestId: ""`. */
describe('writeError without a request id', () => {
  it('edge: requestId falls back to an empty string', () => {
    const sent: { status?: number; body?: unknown } = {};
    const res = {
      setHeader: () => undefined,
      status: (s: number) => {
        sent.status = s;
        return res;
      },
      json: (b: unknown) => {
        sent.body = b;
      },
    } as unknown as Response;
    writeError({} as Request, res, new DomainError('NOT_FOUND'));
    expect(sent).toEqual({ status: 404, body: { code: 'NOT_FOUND', message: 'not found', params: {}, requestId: '' } });
  });
});
