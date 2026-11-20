import { randomBytes } from 'node:crypto';

/**
 * UUIDv7 made in the app (same format as Postgres 18's uuidv7()): 48-bit millisecond time +
 * random bits, so ids stay time-ordered (good for btree indexes and keyset paging).
 *
 * Used when the id is needed BEFORE the insert, e.g. to bind an encrypted field to its row
 * (the row id goes into the AAD).
 */
export function uuidv7(): string {
  const bytes = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++)
    bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
