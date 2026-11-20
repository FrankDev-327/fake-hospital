import {
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request } from 'express';
import { SERVICE_TOKEN_HEADER } from '@hospital/auth';
import { currentRequestId } from '@hospital/logging';

type Service =
  'identity' | 'patients' | 'clinical' | 'medication' | 'admissions';

const TIMEOUT_MS = 5_000;

/**
 * Reads data for a PDF from the service that owns it, ON BEHALF OF THE USER who asked for the
 * print: their access token is forwarded. So each service runs its own access check and audits
 * the read as that user, and documents can never see more than the person printing.
 *
 * Calls go to the services directly (internal network), not through the public gateway.
 *   IDENTITY_URL=http://identity:3000, PATIENTS_URL=..., CLINICAL_URL=..., MEDICATION_URL=..., ADMISSIONS_URL=...
 */
@Injectable()
export class ServiceClient {
  private readonly urls: Record<Service, string | undefined> = {
    identity: process.env.IDENTITY_URL,
    patients: process.env.PATIENTS_URL,
    clinical: process.env.CLINICAL_URL,
    medication: process.env.MEDICATION_URL,
    admissions: process.env.ADMISSIONS_URL,
  };

  /** POST as the user (same rules as get). */
  post<T>(
    service: Service,
    path: string,
    body: unknown,
    req: Request,
  ): Promise<T> {
    return this.call<T>(service, path, req, { method: 'POST', body });
  }

  /**
   * Service-to-service call with this service's own token (no user: e.g. a webhook being
   * processed). Only reaches routes marked @Internal('documents').
   */
  internalPost<T>(service: Service, path: string, body: unknown): Promise<T> {
    return this.call<T>(service, path, null, { method: 'POST', body });
  }

  get<T>(service: Service, path: string, req: Request): Promise<T> {
    return this.call<T>(service, path, req, { method: 'GET' });
  }

  private async call<T>(
    service: Service,
    path: string,
    req: Request | null,
    opts: { method: 'GET' | 'POST'; body?: unknown },
  ): Promise<T> {
    const base = this.urls[service];
    if (!base)
      throw new ServiceUnavailableException({
        error: 'source_not_configured',
        service,
      });
    let res: Response;
    try {
      const headers: Record<string, string> = {
        'x-request-id': currentRequestId() ?? '',
      };
      if (req) headers.authorization = req.headers.authorization ?? '';
      else headers[SERVICE_TOKEN_HEADER] = process.env.SERVICE_TOKEN ?? '';
      if (opts.body !== undefined) headers['content-type'] = 'application/json';
      res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
        method: opts.method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // down or too slow: say which, the user can retry
      throw new ServiceUnavailableException({
        error: 'source_unavailable',
        service,
      });
    }
    if (res.status === 404)
      throw new NotFoundException({ error: 'not_found', service });
    if (!res.ok) {
      // 401/403 from the owner mean the same for this print; anything else is the owner's problem
      const status =
        res.status === 401 || res.status === 403 ? res.status : 502;
      throw new HttpException(
        { error: 'source_error', service, status: res.status },
        status,
      );
    }
    return (await res.json()) as T;
  }
}
