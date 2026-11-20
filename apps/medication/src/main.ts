import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { JsonLogger, requestContext } from '@hospital/logging';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const logger = new JsonLogger('medication');
  const app = await NestFactory.create(AppModule, { logger, bufferLogs: true });
  // first: request id for every log line of the request + one access log line per request
  app.use(requestContext((line) => logger.line(line)));
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
