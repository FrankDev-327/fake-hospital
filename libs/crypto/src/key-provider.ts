import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
} from '@aws-sdk/client-kms';

/**
 * Who holds the master key. The app only ever asks it to:
 *   - make a new data key (DEK): returns it in plain AND wrapped (encrypted by the master key)
 *   - unwrap a stored DEK
 * The master key itself never reaches the app.
 */
export interface KeyProvider {
  generateDataKey(): Promise<{ plaintext: Buffer; wrapped: Buffer }>;
  unwrap(wrapped: Buffer): Promise<Buffer>;
}

/**
 * AWS KMS (Floci locally, the hospital's KMS/HSM in a real install).
 * EncryptionContext = { service }: a DEK wrapped for "patients" can only be unwrapped by a
 * request that says "patients", and KMS logs every unwrap with that context.
 */
export class KmsKeyProvider implements KeyProvider {
  constructor(
    private readonly kms: KMSClient,
    private readonly keyId: string,
    private readonly service: string,
  ) {}

  async generateDataKey() {
    const out = await this.kms.send(
      new GenerateDataKeyCommand({
        KeyId: this.keyId,
        KeySpec: 'AES_256',
        EncryptionContext: { service: this.service },
      }),
    );
    if (!out.Plaintext || !out.CiphertextBlob)
      throw new Error('KMS returned no data key');
    return {
      plaintext: Buffer.from(out.Plaintext),
      wrapped: Buffer.from(out.CiphertextBlob),
    };
  }

  async unwrap(wrapped: Buffer) {
    const out = await this.kms.send(
      new DecryptCommand({
        CiphertextBlob: wrapped,
        KeyId: this.keyId,
        EncryptionContext: { service: this.service },
      }),
    );
    if (!out.Plaintext) throw new Error('KMS returned no plaintext');
    return Buffer.from(out.Plaintext);
  }
}

/**
 * Master key from an env variable, for running a service on a laptop without KMS and for
 * tests. Still real AES-256-GCM, nothing is stored in plain text, but the master key sits in
 * the process: refused when NODE_ENV=production.
 */
export class LocalKeyProvider implements KeyProvider {
  private readonly masterKey: Buffer;

  constructor(
    masterKeyB64: string,
    private readonly service: string,
  ) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'LocalKeyProvider is for local runs and tests only; use KMS in production',
      );
    }
    this.masterKey = Buffer.from(masterKeyB64, 'base64');
    if (this.masterKey.length !== 32)
      throw new Error('LOCAL_MASTER_KEY_B64 must be 32 bytes');
  }

  async generateDataKey() {
    const plaintext = randomBytes(32);
    return { plaintext, wrapped: this.wrap(plaintext) };
  }

  async unwrap(wrapped: Buffer) {
    const iv = wrapped.subarray(0, 12);
    const tag = wrapped.subarray(12, 28);
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAAD(Buffer.from(this.service));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(wrapped.subarray(28)),
      decipher.final(),
    ]);
  }

  private wrap(plaintext: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    cipher.setAAD(Buffer.from(this.service));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
}
