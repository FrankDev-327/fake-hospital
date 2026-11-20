import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** The current request's id, anywhere in the code (logs, events), without passing it around. */
export const currentRequestId = (): string | undefined =>
  storage.getStore()?.requestId;

/** Runs `work` with a request id set (for Kafka consumers: use the event's requestId). */
export const runWithRequestId = <T>(
  requestId: string | null | undefined,
  work: () => T,
): T => storage.run({ requestId: requestId ?? randomUUID() }, work);

/**
 * Express middleware, first in every service: takes x-request-id (set by the gateway) or
 * makes one, and keeps it for the whole request. Then one access log line per request when
 * the response is sent: method, route TEMPLATE (/patients/:patientId, never the real URL or
 * query string: searches carry names), status, duration.
 */
export const requestContext =
  (log: (line: Record<string, unknown>) => void) =>
  (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers['x-request-id'];
    const requestId =
      (Array.isArray(header) ? header[0] : header) || randomUUID();
    const started = performance.now();
    res.setHeader('x-request-id', requestId);
    storage.run({ requestId }, () => {
      res.on('finish', () => {
        const route = (req.route as { path?: string } | undefined)?.path;
        // health probes every few seconds would drown the logs
        if (route?.startsWith('/health')) return;
        log({
          msg: 'request',
          method: req.method,
          route: route ?? 'unmatched',
          status: res.statusCode,
          durationMs: Math.round(performance.now() - started),
        });
      });
      next();
    });
  };
