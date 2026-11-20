import { register } from 'node:module';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

/**
 * OpenTelemetry tracing, preloaded before the app (same setup as fake-alzura):
 *   node --import @hospital/telemetry dist/src/main.js
 * Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set (compose: http://alloy:4318), so local runs
 * don't send traces anywhere. OTEL_SERVICE_NAME names the service in Tempo.
 *
 * Calls between services (gateway -> service, documents -> patients) carry the W3C
 * traceparent header automatically, so one request is one trace across services.
 * Kafka hops are not traced (the outbox publishes later, outside the request); the request id
 * in every event and log line links them instead.
 */
const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

if (endpoint) {
  // NestJS 12 is ESM only: patching ESM imports needs this loader hook, before any
  // instrumented module (http, express, pg, @nestjs/core) is loaded.
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

  const isNoise = (url = '') => url === '/metrics' || url.startsWith('/health');

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'fake-hospital',
    }),
    traceExporter: new OTLPTraceExporter(), // <endpoint>/v1/traces
    instrumentations: [
      // scrapes and health probes would flood Tempo with useless traces
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => isNoise(req.url),
      }),
      new ExpressInstrumentation(),
      new NestInstrumentation(),
      // one span per SQL statement; parameter VALUES are not recorded (patient data)
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
    ],
  });
  sdk.start();

  // flush the last spans before the container stops
  process.once('SIGTERM', () => {
    void sdk.shutdown().finally(() => process.exit(0));
  });
}

export {};
