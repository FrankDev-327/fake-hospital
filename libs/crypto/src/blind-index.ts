import { createHmac, hkdfSync } from 'node:crypto';

/**
 * Blind index: lets the DB find a row by an exact encrypted value (OIB, MBO, email) without
 * ever seeing it. We store HMAC(key, normalized value) next to the ciphertext; a search
 * computes the same HMAC and does an indexed equality lookup.
 *
 * One subkey per purpose (HKDF), so the same digits as OIB and as MBO give unrelated hashes
 * and a hash can't be matched across columns.
 *
 * The root key is wrapped by KMS (env BLIND_INDEX_KEY_ENC) and unwrapped once at startup.
 * Exact match only, by design: no prefixes, no ranges (that would leak more).
 */
export class BlindIndex {
  private readonly subkeys = new Map<string, Buffer>();

  constructor(private readonly rootKey: Buffer) {
    if (rootKey.length !== 32)
      throw new Error('blind index key must be 32 bytes');
  }

  hash(purpose: string, normalizedValue: string): Buffer {
    return createHmac('sha256', this.subkey(purpose))
      .update(normalizedValue, 'utf8')
      .digest();
  }

  hashOptional(
    purpose: string,
    normalizedValue: string | null | undefined,
  ): Buffer | null {
    return normalizedValue ? this.hash(purpose, normalizedValue) : null;
  }

  private subkey(purpose: string): Buffer {
    let key = this.subkeys.get(purpose);
    if (!key) {
      key = Buffer.from(
        hkdfSync(
          'sha256',
          this.rootKey,
          Buffer.alloc(0),
          `blind-index:${purpose}`,
          32,
        ),
      );
      this.subkeys.set(purpose, key);
    }
    return key;
  }
}
