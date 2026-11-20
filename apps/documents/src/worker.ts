import 'dotenv/config';
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CryptoModule } from '@hospital/crypto';
import { createServer } from 'node:http';
import { JsonLogger } from '@hospital/logging';
import { registry, startMetrics } from '@hospital/metrics';
import { dbdatasource } from '../orm.js';
import { OcrWorker } from './intake/ocr.worker.js';
import { Storage } from './storage/storage.js';

/**
 * The OCR worker process: same image as the documents API, started with
 *   node dist/src/worker.js
 * No HTTP server, no Kafka: it only takes jobs from the document_extractions table.
 * Needs tesseract + poppler (the worker Docker target installs them).
 */
@Module({
  imports: [
    TypeOrmModule.forRoot(dbdatasource),
    CryptoModule.forRoot({ service: 'documents' }),
  ],
  providers: [Storage, OcrWorker],
})
class WorkerModule {}

const logger = new JsonLogger('documents-ocr-worker');
const app = await NestFactory.createApplicationContext(WorkerModule, {
  logger,
  bufferLogs: true,
});
app.enableShutdownHooks();
logger.log('OCR worker started', 'Worker');

// No Nest HTTP server here: a tiny one only for Alloy to scrape the worker's metrics.
startMetrics('documents-ocr-worker');
const metricsPort = Number(process.env.METRICS_PORT ?? 9100);
createServer((req, res) => {
  if (req.url !== '/metrics') {
    res.writeHead(404).end();
    return;
  }
  void registry
    .metrics()
    .then((body) =>
      res.writeHead(200, { 'content-type': registry.contentType }).end(body),
    );
}).listen(metricsPort);
