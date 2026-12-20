import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { hostname } from 'node:os';
import { AppModule } from './app.module';
import { assertConfig, loadConfig } from './config';
import { startRelay, startScheduler } from './worker/runtime';

/** Worker process (T038): outbox relay + scheduled jobs; on SIGTERM stops claiming and releases its leases. */
async function bootstrap(): Promise<void> {
  const config = loadConfig();
  assertConfig(config);
  const ctx = await NestFactory.createApplicationContext(AppModule.forRoot(config), { bufferLogs: true });
  ctx.useLogger(ctx.get(Logger));
  const instance = `${hostname()}-${process.pid}`;
  const relay = startRelay(ctx, `relay-${instance}`);
  const scheduler = await startScheduler(ctx, `scheduler-${instance}`);
  const shutdown = async () => {
    await relay.stop();
    await scheduler.stop();
    await ctx.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}

void bootstrap().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
