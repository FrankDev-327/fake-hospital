import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { JWT_ALGORITHM, JWT_AUDIENCE, JWT_ISSUER } from '@hospital/contracts';
import type { StaffRole } from '@hospital/contracts';
import { loadSigningKey } from './signing-key.js';

/** Short: an access token can't be revoked, so a deactivated user keeps access for at most this. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
/** About one shift. */
export const REFRESH_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

@Injectable()
export class TokenService {
  async accessToken(staffId: string, role: StaffRole): Promise<string> {
    const { privateKey, kid } = await loadSigningKey();
    return new SignJWT({ role })
      .setProtectedHeader({ alg: JWT_ALGORITHM, kid })
      .setSubject(staffId)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(privateKey);
  }

  /** A random opaque refresh token. Only its SHA-256 is stored. */
  newRefreshToken(): { token: string; hash: Buffer; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      hash: this.hash(token),
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    };
  }

  hash(token: string): Buffer {
    return createHash('sha256').update(token).digest();
  }

  async jwks() {
    return { keys: [(await loadSigningKey()).publicJwk] };
  }
}
