import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { assertConfig, loadConfig } from './config';

/** API process (T030, T037, T038): refuses weak config, serves `/api`, drains on SIGTERM. */
async function bootstrap(): Promise<void> {
  const config = loadConfig();
  assertConfig(config);
  const app = await NestFactory.create(AppModule.forRoot(config), { bodyParser: false, bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(config.port);
}

void bootstrap().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
