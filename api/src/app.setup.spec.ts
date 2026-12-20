import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from './app.setup';

@Controller('ping')
class PingController {
  @Get()
  ping() {
    return { ok: true };
  }
}

/** Review B6: the framework name is not advertised. */
describe('configureApp', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [PingController] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(() => app.close());

  it('happy: GET /api/ping answers 200 under the api prefix', async () => {
    await request(app.getHttpServer()).get('/api/ping').expect(200, { ok: true });
  });

  it('negative: no X-Powered-By header on a success, nor on an unknown route (404)', async () => {
    expect((await request(app.getHttpServer()).get('/api/ping')).headers['x-powered-by']).toBeUndefined();
    const nf = await request(app.getHttpServer()).get('/api/nope');
    expect(nf.status).toBe(404);
    expect(nf.headers['x-powered-by']).toBeUndefined();
  });
});
