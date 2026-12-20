import { Body, Controller, Get, INestApplication, Param, Post, Query } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsInt, IsString, MaxLength, Min } from 'class-validator';
import request from 'supertest';
import { DomainError } from '../domain/domain-error';
import { ERROR_STATUS, ErrorCode } from '../domain/error-code';
import { applyHttpBasics } from './http-basics';
import { parseCursor, parseSort } from './list-params';
import { UuidParamPipe } from './validation.pipe';

class SampleDto {
  @IsString()
  @MaxLength(5)
  name!: string;

  @IsInt()
  @Min(1)
  count!: number;
}

const dbError = (kind: string): Error => {
  switch (kind) {
    case 'acquire':
      return Object.assign(new Error('Knex: Timeout acquiring a connection'), { name: 'KnexTimeoutError' });
    case 'lock':
      return Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    case 'statement':
      return Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    default:
      return Object.assign(new Error('deadlock detected'), { code: '40P01' });
  }
};

@Controller('t')
class SampleController {
  @Post('dto')
  dto(@Body() body: SampleDto) {
    return body;
  }
  @Get('code/:code')
  code(@Param('code') code: ErrorCode) {
    throw new DomainError(code, { n: 1 });
  }
  @Get('item/:id')
  item(@Param('id', new UuidParamPipe('id')) id: string) {
    return { id };
  }
  @Get('list')
  list(@Query('cursor') cursor?: string, @Query('sort') sort?: string) {
    parseCursor(cursor);
    return parseSort(sort, ['name', 'createdAt'] as const, { field: 'createdAt', dir: 'desc' });
  }
  @Get('boom')
  boom() {
    throw new Error('secret internals');
  }
  @Get('db/:kind')
  db(@Param('kind') kind: string) {
    throw dbError(kind);
  }
}

/** T014: error mapping of contracts/api.md §Error codes and R§3 / R§12. */
describe('HttpErrorFilter + http basics', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [SampleController] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    app.setGlobalPrefix('api');
    applyHttpBasics(app);
    await app.init();
  });
  afterAll(async () => app.close());

  const http = () => request(app.getHttpServer());

  const expectError = (res: request.Response, status: number, code: string) => {
    expect({ status: res.status, code: res.body.code }).toEqual({ status, code });
    expect(typeof res.body.message).toBe('string');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  };

  it.each(Object.entries(ERROR_STATUS))('happy: DomainError %s → %d with params', async (code, status) => {
    const res = await http().get(`/api/t/code/${code}`);
    expectError(res, status, code);
    expect(res.body.params).toEqual({ n: 1 });
  });

  it('validation: DTO errors → 400 VALIDATION_FAILED with fields[{field, rule, params}]', async () => {
    const res = await http().post('/api/t/dto').send({ name: 'toolong', count: 0 });
    expectError(res, 400, 'VALIDATION_FAILED');
    expect(res.body.fields).toEqual(
      expect.arrayContaining([
        { field: 'name', rule: 'maxLength', params: { max: 5 } },
        { field: 'count', rule: 'min', params: { min: 1 } },
      ]),
    );
  });

  it('validation: an unknown body field → 400 rule unknownField', async () => {
    const res = await http().post('/api/t/dto').send({ name: 'ok', count: 1, extra: true });
    expectError(res, 400, 'VALIDATION_FAILED');
    expect(res.body.fields).toEqual([{ field: 'extra', rule: 'unknownField', params: {} }]);
  });

  it('validation: malformed JSON → 400 VALIDATION_FAILED', async () => {
    const res = await http().post('/api/t/dto').set('Content-Type', 'application/json').send('{"name":');
    expectError(res, 400, 'VALIDATION_FAILED');
  });

  it('edge: a body over 100 kB → 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await http().post('/api/t/dto').send({ name: 'x'.repeat(101 * 1024), count: 1 });
    expectError(res, 413, 'PAYLOAD_TOO_LARGE');
  });

  it('edge: a body just under 100 kB is parsed (then validated)', async () => {
    const res = await http().post('/api/t/dto').send({ name: 'x'.repeat(99 * 1024), count: 1 });
    expectError(res, 400, 'VALIDATION_FAILED');
  });

  it('negative: unknown route → 404 NOT_FOUND', async () => {
    expectError(await http().get('/api/nope'), 404, 'NOT_FOUND');
  });

  it('validation: bad uuid in the path → 400 field id rule uuid', async () => {
    const res = await http().get('/api/t/item/not-a-uuid');
    expectError(res, 400, 'VALIDATION_FAILED');
    expect(res.body.fields).toEqual([{ field: 'id', rule: 'uuid', params: {} }]);
  });

  it('validation: bad cursor → 400 field cursor; bad sort → 400 field sort', async () => {
    const c = await http().get('/api/t/list?cursor=%%%');
    expectError(c, 400, 'VALIDATION_FAILED');
    expect(c.body.fields[0]).toMatchObject({ field: 'cursor', rule: 'cursor' });
    const s = await http().get('/api/t/list?sort=password:asc');
    expectError(s, 400, 'VALIDATION_FAILED');
    expect(s.body.fields[0]).toMatchObject({ field: 'sort', rule: 'sort' });
  });

  it('negative: an unknown error → 500 INTERNAL without internals', async () => {
    const res = await http().get('/api/t/boom');
    expectError(res, 500, 'INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('secret internals');
  });

  it.each(['acquire', 'lock', 'statement', 'deadlock'])(
    'edge: DB busy error %s → 503 BUSY_RETRY + Retry-After: 1',
    async (kind) => {
      const res = await http().get(`/api/t/db/${kind}`);
      expectError(res, 503, 'BUSY_RETRY');
      expect(res.headers['retry-after']).toBe('1');
    },
  );

  it('edge: the request id is server-generated (a client X-Request-Id is ignored)', async () => {
    const res = await http().get('/api/nope').set('X-Request-Id', 'client-chosen');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });
});
