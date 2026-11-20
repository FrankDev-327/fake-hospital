import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { KMSClient } from '@aws-sdk/client-kms';
import { BlindIndex } from './blind-index.js';
import { FieldCrypto } from './field-crypto.js';
import { KmsKeyProvider, LocalKeyProvider } from './key-provider.js';
import type { KeyProvider } from './key-provider.js';

export const KEY_PROVIDER = Symbol('KEY_PROVIDER');

/**
 * Env:
 *   KMS_KEY_ID (+ KMS_ENDPOINT for Floci, AWS_REGION)   -> AWS KMS
 *   or LOCAL_MASTER_KEY_B64 (32 bytes, not in production) -> local key, for laptop runs/tests
 *   BLIND_INDEX_KEY_ENC: the blind index root key, wrapped by the same key provider
 *   or BLIND_INDEX_KEY_ENC_FILE: a file holding it (compose: written by Floci's init hook to a
 *   shared volume; it's ciphertext, useless without KMS)
 */
async function readWrappedBlindIndexKey(): Promise<string> {
  if (process.env.BLIND_INDEX_KEY_ENC) return process.env.BLIND_INDEX_KEY_ENC;
  const file = process.env.BLIND_INDEX_KEY_ENC_FILE;
  if (!file)
    throw new Error('Set BLIND_INDEX_KEY_ENC or BLIND_INDEX_KEY_ENC_FILE');
  const { readFile } = await import('node:fs/promises');
  return (await readFile(file, 'utf8')).trim();
}

export function createKeyProvider(service: string): KeyProvider {
  if (process.env.KMS_KEY_ID) {
    const kms = new KMSClient({
      region: process.env.AWS_REGION ?? 'eu-central-1',
      endpoint: process.env.KMS_ENDPOINT || undefined,
    });
    return new KmsKeyProvider(kms, process.env.KMS_KEY_ID, service);
  }
  if (process.env.LOCAL_MASTER_KEY_B64)
    return new LocalKeyProvider(process.env.LOCAL_MASTER_KEY_B64, service);
  throw new Error(
    'Set KMS_KEY_ID (KMS) or LOCAL_MASTER_KEY_B64 (local runs only)',
  );
}

@Module({})
export class CryptoModule {
  /** CryptoModule.forRoot({ service: 'patients' }) */
  static forRoot(options: { service: string }): DynamicModule {
    return {
      module: CryptoModule,
      global: true,
      providers: [
        {
          provide: KEY_PROVIDER,
          useFactory: () => createKeyProvider(options.service),
        },
        {
          provide: FieldCrypto,
          inject: [KEY_PROVIDER],
          useFactory: (keys: KeyProvider) => new FieldCrypto(keys),
        },
        {
          provide: BlindIndex,
          inject: [KEY_PROVIDER],
          // unwrapped once at startup: a missing/broken key stops the service from starting
          useFactory: async (keys: KeyProvider) => {
            const wrapped = await readWrappedBlindIndexKey();
            return new BlindIndex(
              await keys.unwrap(Buffer.from(wrapped, 'base64')),
            );
          },
        },
      ],
      exports: [KEY_PROVIDER, FieldCrypto, BlindIndex],
    };
  }
}
