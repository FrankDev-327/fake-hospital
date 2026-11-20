import { createParamDecorator, SetMetadata } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { PUBLIC_ROUTE } from '@hospital/contracts';
import type { AuthUser, StaffRole } from '@hospital/contracts';

export const ROLES = 'hospital:roles';

/** No login needed. Use sparingly: login, JWKS, health. */
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);

/** Only these roles may call the route (on top of being logged in). */
export const Roles = (...roles: StaffRole[]) => SetMetadata(ROLES, roles);

/** The logged-in staff member: (@CurrentUser() user: AuthUser). */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<{ user: AuthUser }>().user,
);
