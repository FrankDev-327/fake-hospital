import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import {
  JWT_ALGORITHM,
  JWT_AUDIENCE,
  JWT_ISSUER,
  PUBLIC_ROUTE,
  STAFF_ROLES,
} from '@hospital/contracts';
import type { AuthUser, StaffRole } from '@hospital/contracts';
import type { Request } from 'express';
import { ROLES } from './decorators.js';
import { INTERNAL_CALLERS, verifyServiceCaller } from './internal.js';

export const JWKS = Symbol('JWKS');

/**
 * Global guard in every service. Login is required unless the route is @Public().
 *
 * The token is verified HERE with identity's public key (JWKS, fetched once and cached by
 * jose), not by calling identity per request. So if identity goes down, staff who are already
 * logged in keep working until their access token expires (15 min) and can't refresh.
 *
 * Then @Roles(...) is checked. Which patients a user may see is NOT in the token: that's the
 * access check in each service (local patient_access copy), because assignments change
 * during a shift and a token can't be taken back.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(JWKS) private readonly jwks: JWTVerifyGetKey,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets))
      return true;

    // service-to-service routes: a service token instead of a user's login
    const callers = this.reflector.getAllAndOverride<string[] | undefined>(
      INTERNAL_CALLERS,
      targets,
    );
    if (callers) {
      const req = context
        .switchToHttp()
        .getRequest<Request & { service?: string }>();
      req.service = verifyServiceCaller(req, callers);
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new UnauthorizedException({ error: 'missing_token' });

    let user: AuthUser;
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        algorithms: [JWT_ALGORITHM],
      });
      const role = payload.role as StaffRole;
      if (!payload.sub || !STAFF_ROLES.includes(role))
        throw new Error('bad claims');
      user = { id: payload.sub, role };
    } catch {
      // expired, bad signature, unknown key, wrong issuer: same answer, no details
      throw new UnauthorizedException({ error: 'invalid_token' });
    }
    request.user = user;

    const roles = this.reflector.getAllAndOverride<StaffRole[] | undefined>(
      ROLES,
      targets,
    );
    if (roles && !roles.includes(user.role))
      throw new ForbiddenException({ error: 'forbidden' });
    return true;
  }
}
