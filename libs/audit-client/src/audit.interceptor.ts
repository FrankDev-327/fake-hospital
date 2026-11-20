import { Injectable } from '@nestjs/common';
import type {
  CallHandler,
  ExecutionContext,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import { catchError, from, mergeMap, Observable, throwError } from 'rxjs';
import type { AuthUser } from '@hospital/contracts';
import { AuditPublisher } from './audit.publisher.js';
import { requestMeta } from './request-meta.js';

type AuthedRequest = Request & { user?: AuthUser };

/**
 * Audits what the services don't audit themselves:
 *
 * - every successful READ (GET) by a logged-in user, BEFORE the response is sent. If the audit
 *   record can't be saved, the read fails (500): in a hospital, an unrecorded look at a chart
 *   is worse than a failed one.
 * - every FAILED request by a logged-in user (403, 404, 409...), e.g. someone probing patient
 *   ids that aren't theirs. Best effort: the original error is returned either way.
 *
 * Successful writes are NOT recorded here: each service records them inside the same
 * transaction as the change (AuditPublisher.record), so the change and its record commit
 * together. Public routes (login, health) record themselves or nothing.
 *
 * Recorded: route template (/staff/:id, never the query string: searches carry names), the
 * :id / :patientId params, status. Never bodies.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditPublisher,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      mergeMap((body) => {
        if (!req.user || req.method !== 'GET') return [body];
        return from(this.write(req, res.statusCode, 'read').then(() => body));
      }),
      catchError((error: unknown) => {
        if (!req.user) return throwError(() => error);
        const status =
          (error as { getStatus?: () => number }).getStatus?.() ?? 500;
        return from(
          this.write(req, status, 'denied_or_failed').catch(() => undefined),
        ).pipe(mergeMap(() => throwError(() => error)));
      }),
    );
  }

  private write(req: AuthedRequest, status: number, action: string) {
    const user = req.user!;
    const params = (req.params ?? {}) as Record<string, string | undefined>;
    const route = (req.route as { path?: string } | undefined)?.path ?? null;
    return this.dataSource.transaction((m) =>
      this.audit.record(m, requestMeta(req), {
        action,
        actorId: user.id,
        actorRole: user.role,
        entityType: route,
        entityId: params.id ?? null,
        patientId: params.patientId ?? null,
        metadata: { method: req.method, status },
      }),
    );
  }
}
