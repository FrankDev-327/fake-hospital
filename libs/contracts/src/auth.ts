import type { StaffRole } from './roles.js';

/** Who is calling, taken from a verified access token. */
export interface AuthUser {
  id: string;
  role: StaffRole;
}

/** Access token claims. Kept tiny on purpose: no names, no patient lists (they go stale). */
export const JWT_ISSUER = 'fake-hospital/identity';
export const JWT_AUDIENCE = 'fake-hospital';
export const JWT_ALGORITHM = 'ES256';

/** Route metadata key for "no login needed" (health checks, login itself, JWKS). */
export const PUBLIC_ROUTE = 'hospital:public-route';
