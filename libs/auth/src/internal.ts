import { SetMetadata, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export const INTERNAL_CALLERS = 'hospital:internal-callers';
export const SERVICE_TOKEN_HEADER = 'x-service-token';

/**
 * A route only other SERVICES may call (no user involved, e.g. a webhook being processed):
 *
 *   @Internal('documents')
 *   @Post('internal/patients/match-sender')
 *
 * The caller sends its secret token in x-service-token. The receiver knows the allowed callers'
 * tokens from INTERNAL_TOKENS="documents=<token>,admissions=<token>" (env, from .env / secrets).
 * Internal routes live under /internal and the gateway refuses every /internal path, so they
 * are only reachable on the private network, AND they need the token.
 *
 * Kept deliberately small: static per-service secrets. A real install would use mTLS or
 * short-lived tokens from identity (client credentials).
 */
export const Internal = (...callers: string[]) =>
  SetMetadata(INTERNAL_CALLERS, callers);

let tokens: Map<string, Buffer> | undefined;
const allowedTokens = () =>
  (tokens ??= new Map(
    (process.env.INTERNAL_TOKENS ?? '')
      .split(',')
      .map((pair) => pair.trim().split('='))
      .filter(([name, token]) => name && token && token.length >= 32)
      .map(([name, token]) => [name, Buffer.from(token)]),
  ));

/** Which allowed service is calling, or 401. Constant-time compare (no timing leak). */
export function verifyServiceCaller(req: Request, callers: string[]): string {
  const header = req.headers[SERVICE_TOKEN_HEADER];
  const presented = Buffer.from(typeof header === 'string' ? header : '');
  for (const name of callers) {
    const expected = allowedTokens().get(name);
    if (
      expected &&
      expected.length === presented.length &&
      timingSafeEqual(expected, presented)
    )
      return name;
  }
  throw new UnauthorizedException({ error: 'invalid_service_token' });
}
