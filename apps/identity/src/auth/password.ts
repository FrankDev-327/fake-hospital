import { hash, verify } from '@node-rs/argon2';

/**
 * argon2id with the library defaults (19 MiB memory, 2 passes: the OWASP baseline).
 * Runs on the libuv thread pool, so hashing doesn't block the event loop.
 */
export const hashPassword = (password: string) => hash(password);

// Built once at startup, so even the first login with an unknown email isn't slower.
const dummyHash = hash('dummy-password-for-timing');

/**
 * Checks a password. With no stored hash (unknown email) it still runs a full verify against
 * a dummy hash, so "no such user" and "wrong password" take the same time and an attacker
 * can't find valid emails by timing.
 */
export const verifyPassword = async (
  storedHash: string | undefined,
  password: string,
) => {
  const target = storedHash ?? (await dummyHash);
  const ok = await verify(target, password).catch(() => false);
  return storedHash !== undefined && ok;
};
