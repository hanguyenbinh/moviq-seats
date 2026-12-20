import { INestApplication } from '@nestjs/common';
import { applyHttpBasics } from './shared/web/http-basics';

/** Pipes, filters, prefix, trust proxy, no X-Powered-By — used by main.ts and every int test (R§3; T030). Guards come from AppModule. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  const express = app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void; disable(k: string): void };
  express.set('trust proxy', 1);
  express.disable('x-powered-by');
  applyHttpBasics(app);
}
