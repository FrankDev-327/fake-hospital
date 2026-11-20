import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { calculateJwkThumbprint, createLocalJWKSet } from 'jose';
import type { JWK } from 'jose';
import { JWT_ALGORITHM } from '@hospital/contracts';

export interface SigningKey {
  privateKey: KeyObject;
  kid: string;
  publicJwk: JWK;
}

let cached: Promise<SigningKey> | undefined;

/**
 * The ES256 key identity signs access tokens with. JWT_PRIVATE_KEY_B64 = base64 of a PKCS#8
 * PEM (create one with `pnpm --filter @hospital/identity dev:jwt-key`). Every copy of identity
 * gets the same key. Only the public half leaves this service (JWKS).
 * In a real install the private key would live in the hospital's KMS/HSM and never be in env.
 */
export const loadSigningKey = (): Promise<SigningKey> =>
  (cached ??= (async () => {
    const b64 = process.env.JWT_PRIVATE_KEY_B64;
    if (!b64) throw new Error('JWT_PRIVATE_KEY_B64 is not set');
    const privateKey = createPrivateKey(
      Buffer.from(b64, 'base64').toString('utf8'),
    );
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as JWK;
    const kid = await calculateJwkThumbprint(jwk);
    return {
      privateKey,
      kid,
      publicJwk: { ...jwk, kid, alg: JWT_ALGORITHM, use: 'sig' },
    };
  })());

/** Identity verifies its own tokens with the key in memory (no HTTP call to itself). */
export const localJwks = async () =>
  createLocalJWKSet({ keys: [(await loadSigningKey()).publicJwk] });
