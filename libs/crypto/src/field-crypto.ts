import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DekCache } from './dek-cache.js';
import type { KeyProvider } from './key-provider.js';

/** First byte of every ciphertext, so the format can change later without guessing. */
const FORMAT_V1 = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** One record's key: the wrapped DEK is stored in the row (dek_enc), the plain one only in memory. */
export interface RecordKey {
  dek: Buffer;
  dekEnc: Buffer;
}

/**
 * Envelope encryption for personal fields (OIB, MBO, date of birth, address, phone...).
 *
 *   const key = await crypto.newRecordKey();              // one per patient
 *   row.dekEnc = key.dekEnc;
 *   row.oibEnc = crypto.encrypt(key, 'oib', '12345678903');
 *   ...
 *   const key = await crypto.recordKey(row.dekEnc);       // cached after the first time
 *   const oib = crypto.decrypt(key, 'oib', row.oibEnc);
 *
 * AES-256-GCM: encrypts AND detects tampering. The field name is bound as AAD, so an
 * encrypted OIB copied into the phone column fails to decrypt instead of showing up as a phone.
 * Format: [version 1B][iv 12B][tag 16B][ciphertext].
 */
export class FieldCrypto {
  private readonly cache: DekCache;

  constructor(private readonly keys: KeyProvider) {
    this.cache = new DekCache((wrapped) => keys.unwrap(wrapped));
  }

  async newRecordKey(): Promise<RecordKey> {
    const { plaintext, wrapped } = await this.keys.generateDataKey();
    this.cache.put(wrapped, plaintext);
    return { dek: plaintext, dekEnc: wrapped };
  }

  async recordKey(dekEnc: Buffer): Promise<RecordKey> {
    return { dek: await this.cache.get(dekEnc), dekEnc };
  }

  encrypt(key: RecordKey, field: string, value: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key.dek, iv);
    cipher.setAAD(Buffer.from(field));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([
      Buffer.from([FORMAT_V1]),
      iv,
      cipher.getAuthTag(),
      body,
    ]);
  }

  /** null in, null out: optional fields stay optional. */
  encryptOptional(
    key: RecordKey,
    field: string,
    value: string | null | undefined,
  ): Buffer | null {
    return value === null || value === undefined
      ? null
      : this.encrypt(key, field, value);
  }

  decrypt(key: RecordKey, field: string, blob: Buffer): string {
    if (blob[0] !== FORMAT_V1) throw new Error('unknown ciphertext format');
    const iv = blob.subarray(1, 1 + IV_BYTES);
    const tag = blob.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key.dek, iv);
    decipher.setAAD(Buffer.from(field));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(blob.subarray(1 + IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
  }

  decryptOptional(
    key: RecordKey,
    field: string,
    blob: Buffer | null,
  ): string | null {
    return blob === null ? null : this.decrypt(key, field, blob);
  }
}
