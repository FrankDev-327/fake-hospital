import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { NextFunction, Request, Response } from 'express';
import { currentRequestId } from '@hospital/logging';
import { AddressBook, parseUpstreams } from './upstreams.js';
import type { Upstream } from './upstreams.js';

/** What staff can do, and which services each needs (status page / degraded banner). */
const FEATURES: Record<string, string[]> = {
  login: ['identity'],
  patient_registration: ['patients'],
  charting: ['clinical'],
  lab: ['clinical'],
  prescribing: ['medication'],
  beds_and_appointments: ['admissions'],
  documents_and_printing: ['documents'],
  reports: ['reporting'],
  live_updates: ['live'],
};

/** A request to a service that takes longer than this gets 504. */
const UPSTREAM_TIMEOUT_MS = 10_000;
/** Bodies are small JSON; files go straight to S3 with presigned URLs, never through here. */
const MAX_BODY_BYTES = 1 * 1024 * 1024;
/** The email intake webhook carries attachments: bigger limit, only on that path. */
const MAX_INTAKE_BODY_BYTES = 30 * 1024 * 1024;

/** Headers that belong to one connection and must not be forwarded (RFC 9110 7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]);

/** Errors that mean the request never reached the service, so trying another copy is safe. */
const CONNECT_ERRORS = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNRESET',
]);

const errorCode = (error: unknown): string | undefined => {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return cause?.code ?? (error as { code?: string })?.code;
};

class BodyTooLargeError extends Error {}

async function readBody(
  req: Request,
  maxBytes: number,
): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new BodyTooLargeError();
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

/**
 * Forwards /api/<service>/<path> to one copy of <service>.
 *
 * - picks the copy round robin; if it can't be reached (connection refused), tries the next
 *   copy. That retry is safe for every method because the request never arrived.
 *   A timeout is NOT retried: the service may have done the work already.
 * - gives every request an x-request-id (always generated here, a client can't choose it)
 *   so logs, audit rows and traces of one request can be found together.
 * - logs method, service, path, status and time. Never the query string: searches carry
 *   patient names.
 *
 * Login checks (JWT) come in slice 1.
 */
@Injectable()
export class ProxyService {
  private readonly logger = new Logger(ProxyService.name);
  private readonly upstreams = parseUpstreams(process.env.UPSTREAMS);
  private readonly addressBook = new AddressBook();

  readonly handle = async (req: Request, res: Response, next: NextFunction) => {
    const started = performance.now();
    const requestId = currentRequestId() ?? randomUUID();
    res.setHeader('x-request-id', requestId);

    // req.url is relative to the /api mount: /identity/staff?x=1
    const [, serviceName = '', ...rest] = req.url.split('/');
    const upstream = this.upstreams.get(serviceName);
    if (!upstream) {
      res.status(404).json({ error: 'unknown_service' });
      return;
    }
    const pathAndQuery = '/' + rest.join('/');
    const path = pathAndQuery.split('?')[0];
    // service-to-service routes and the metrics scrape are never reachable from outside
    if (
      path === '/internal' ||
      path.startsWith('/internal/') ||
      path === '/metrics'
    ) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    let status = 502;
    try {
      const limit =
        serviceName === 'documents' && path.startsWith('/intake/')
          ? MAX_INTAKE_BODY_BYTES
          : MAX_BODY_BYTES;
      const body = await readBody(req, limit);
      const response = await this.forward(
        upstream,
        req,
        pathAndQuery,
        body,
        requestId,
      );
      status = response.status;
      res.status(response.status);
      response.headers.forEach((value, key) => {
        // fetch already decompressed the body, so the encoding/length headers no longer match
        if (
          HOP_BY_HOP.has(key) ||
          key === 'content-encoding' ||
          key === 'content-length' ||
          key === 'set-cookie'
        )
          return;
        res.setHeader(key, value);
      });
      // forEach joins several Set-Cookie headers into one comma string, which browsers misread
      const cookies = response.headers.getSetCookie();
      if (cookies.length) res.setHeader('set-cookie', cookies);
      res.setHeader('x-request-id', requestId);
      if (!response.body) {
        res.end();
      } else {
        Readable.fromWeb(response.body as unknown as WebReadableStream).pipe(
          res,
        );
      }
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        status = 413;
        res.status(413).json({ error: 'body_too_large' });
      } else if ((error as Error)?.name === 'TimeoutError') {
        status = 504;
        res
          .status(504)
          .json({ error: 'upstream_timeout', service: serviceName });
      } else if (res.headersSent) {
        next(error);
      } else {
        status = 502;
        res
          .status(502)
          .json({ error: 'upstream_unavailable', service: serviceName });
      }
    } finally {
      const ms = Math.round(performance.now() - started);
      this.logger.log(
        `${req.method} ${serviceName} ${path} ${status} ${ms}ms request_id=${requestId}`,
      );
    }
  };

  /**
   * The "what's broken" page for the frontend banner: every copy's /health/ready, per service
   * (up / degraded / down copies), then per FEATURE in words staff understand:
   *   ok        every service it needs has all copies up and nothing degraded
   *   degraded  some copies down, or a non-critical problem (e.g. stale allergy data)
   *   down      all copies of a service it needs are down
   */
  async status() {
    const services: Record<
      string,
      { up: number; degraded: number; down: number }
    > = {};
    await Promise.all(
      [...this.upstreams.values()].map(async (upstream) => {
        const counts = { up: 0, degraded: 0, down: 0 };
        let addresses: string[] = [];
        try {
          addresses = await this.addressBook.addressesFor(
            upstream.baseUrl.hostname,
          );
        } catch {
          // name doesn't resolve: no copy running
        }
        await Promise.all(
          addresses.map(async (address) => {
            try {
              const res = await fetch(
                this.urlFor(upstream, address, '/health/ready'),
                {
                  signal: AbortSignal.timeout(2_000),
                },
              );
              const body = (await res.json().catch(() => ({}))) as {
                status?: string;
              };
              if (!res.ok) counts.down += 1;
              else if (body.status === 'degraded') counts.degraded += 1;
              else counts.up += 1;
            } catch {
              counts.down += 1;
            }
          }),
        );
        services[upstream.name] = counts;
      }),
    );
    const features = Object.fromEntries(
      Object.entries(FEATURES).map(([feature, needs]) => {
        const states = needs.map((name) => services[name]).filter(Boolean);
        if (!states.length) return [feature, 'unknown'];
        if (states.some((c) => c.up + c.degraded === 0))
          return [feature, 'down'];
        if (states.some((c) => c.down > 0 || c.degraded > 0))
          return [feature, 'degraded'];
        return [feature, 'ok'];
      }),
    );
    return { features, services };
  }

  private async forward(
    upstream: Upstream,
    req: Request,
    pathAndQuery: string,
    body: Buffer | undefined,
    requestId: string,
  ) {
    const host = upstream.baseUrl.hostname;
    const streaming =
      upstream.name === 'live' && pathAndQuery.startsWith('/stream');
    const addresses = await this.addressBook.addressesFor(host);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (
        value === undefined ||
        HOP_BY_HOP.has(key) ||
        key.startsWith('x-forwarded-')
      )
        continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    }
    headers.set('x-request-id', requestId);
    headers.set('x-forwarded-for', req.socket.remoteAddress ?? '');
    headers.set('x-forwarded-proto', req.protocol);

    let lastError: unknown;
    for (const address of addresses) {
      try {
        return await fetch(this.urlFor(upstream, address, pathAndQuery), {
          method: req.method,
          headers,
          body: body ? new Uint8Array(body) : undefined,
          redirect: 'manual',
          // live streams stay open: no overall timeout for them
          signal: streaming
            ? undefined
            : AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
      } catch (error) {
        lastError = error;
        if (!CONNECT_ERRORS.has(errorCode(error) ?? '')) throw error;
        this.logger.warn(
          `${upstream.name} copy ${address} unreachable, trying the next one`,
        );
        this.addressBook.invalidate(host);
      }
    }
    throw lastError;
  }

  private urlFor(upstream: Upstream, address: string, pathAndQuery: string) {
    const port = upstream.baseUrl.port || '80';
    return `${upstream.baseUrl.protocol}//${address}:${port}${pathAndQuery}`;
  }
}
