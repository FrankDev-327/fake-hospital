import { createHash } from 'node:crypto';

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_ENTRIES = 10_000;

/**
 * Unwrapped DEKs kept in memory (never on disk, never logged) so opening the same patient again
 * doesn't call KMS. LRU with a TTL:
 *   - TTL 10 min: a revoked/rotated master key stops working here within 10 minutes
 *   - max 10k entries: about 320 KB of keys, a ward's worth of patients many times over
 * Parallel requests for the same key share one KMS call (in-flight promise).
 * Evicted keys are overwritten with zeros.
 */
export class DekCache {
  private readonly entries = new Map<
    string,
    { key: Promise<Buffer>; expiresAt: number }
  >();

  constructor(
    private readonly unwrap: (wrapped: Buffer) => Promise<Buffer>,
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly maxEntries = DEFAULT_MAX_ENTRIES,
  ) {}

  get(wrapped: Buffer): Promise<Buffer> {
    const id = createHash('sha256').update(wrapped).digest('base64url');
    const hit = this.entries.get(id);
    if (hit && hit.expiresAt > Date.now()) {
      // move to the end = most recently used
      this.entries.delete(id);
      this.entries.set(id, hit);
      return hit.key;
    }
    if (hit) this.evict(id);

    const key = this.unwrap(wrapped);
    this.entries.set(id, { key, expiresAt: Date.now() + this.ttlMs });
    // a failed unwrap must not stay cached
    key.catch(() => this.entries.delete(id));
    while (this.entries.size > this.maxEntries)
      this.evict(this.entries.keys().next().value!);
    return key;
  }

  /** Remember a DEK we just generated, so the first read after a write needs no KMS call. */
  put(wrapped: Buffer, plaintext: Buffer) {
    const id = createHash('sha256').update(wrapped).digest('base64url');
    this.entries.set(id, {
      key: Promise.resolve(Buffer.from(plaintext)),
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  get size() {
    return this.entries.size;
  }

  private evict(id: string) {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    entry?.key.then((k) => k.fill(0)).catch(() => undefined);
  }
}
