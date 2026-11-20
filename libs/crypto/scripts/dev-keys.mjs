// Local keys for running a service without KMS: a master key and a blind index key wrapped
// by it (same format as LocalKeyProvider). Usage: node libs/crypto/scripts/dev-keys.mjs <service>
// With Floci/KMS the blind index key is made with `aws kms generate-data-key` instead.
import { createCipheriv, randomBytes } from 'node:crypto';

const service = process.argv[2];
if (!service) throw new Error('usage: dev-keys.mjs <service>');
const master = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', master, iv);
cipher.setAAD(Buffer.from(service));
const body = Buffer.concat([cipher.update(randomBytes(32)), cipher.final()]);
console.log(`LOCAL_MASTER_KEY_B64=${master.toString('base64')}`);
console.log(`BLIND_INDEX_KEY_ENC=${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`);
