import type { Request } from 'express';

/** Where a request came from, for audit records. Set by the gateway (services aren't public). */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export const requestMeta = (req: Request): RequestMeta => {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    ?.split(',')[0]
    ?.trim();
  const requestId = req.headers['x-request-id'];
  return {
    ip: first || req.socket.remoteAddress || null,
    userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
    requestId: (Array.isArray(requestId) ? requestId[0] : requestId) ?? null,
  };
};
