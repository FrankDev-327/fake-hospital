import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { JsonLogger, requestContext } from '@hospital/logging';
import { AppModule } from './app.module.js';
import { ProxyService } from './proxy/proxy.service.js';

async function bootstrap() {
  const logger = new JsonLogger('gateway');
  // No body parser: the proxy forwards the raw body as it came.
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger,
    bufferLogs: true,
  });
  // The request id is made HERE, never taken from the client (it ends up in audit records).
  app.use((req: Request, _res: Response, next: NextFunction) => {
    delete req.headers['x-request-id'];
    next();
  });
  // ProxyService writes its own access line (with the target service), so no second one here.
  app.use(requestContext(() => undefined));
  app.enableShutdownHooks();
  // Everything under /api goes to the services; /health and /status are the gateway's own.
  app.use('/api', app.get(ProxyService).handle);
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
