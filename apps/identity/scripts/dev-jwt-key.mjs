// Prints a new ES256 private key as JWT_PRIVATE_KEY_B64=... for local .env files.
// Real installs keep the signing key in the hospital's KMS/HSM.
import { generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
console.log(`JWT_PRIVATE_KEY_B64=${Buffer.from(pem).toString('base64')}`);
