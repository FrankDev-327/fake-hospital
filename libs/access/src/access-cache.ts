import { Logger } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { counter } from '@hospital/metrics';

const TTL_SECONDS = 30;

const lookups = counter({
  name: 'access_cache_lookups_total',
  help: 'Access check cache: hit, miss, or error (Redis down -> database)',
  labelNames: ['result'] as const,
});

/**
 * Optional Redis cache for the access check (REDIS_URL). Only "yes, may see" is cached, for 30 s,
 * as one hash per patient (access:<patientId> -> field <userId>):
 *   - a doctor_patient change for that patient DELetes the hash at once (AccessProjection)
 *   - a doctor_nurse change can't be traced to patients: it waits the 30 s out
 *   - "no" is never cached, so access that was just granted works immediately
 * Redis down or slow (100 ms) = treated as a miss: the database answers. Never a hard dependency.
 */
export class AccessCache implements OnApplicationShutdown {
  private readonly logger = new Logger(AccessCache.name);
  private readonly redis: Redis | null;
  private warned = false;

  constructor() {
    const url = process.env.REDIS_URL;
    this.redis = url
      ? new Redis(url, {
          lazyConnect: false,
          enableOfflineQueue: false, // fail fast while disconnected instead of queueing
          maxRetriesPerRequest: 1,
          commandTimeout: 100,
        })
      : null;
    this.redis?.on('error', (e: Error) => this.warnOnce(e));
  }

  async get(patientId: string, userId: string): Promise<boolean> {
    if (!this.redis) return false;
    try {
      const hit =
        (await this.redis.hget(`access:${patientId}`, userId)) === '1';
      lookups.inc({ result: hit ? 'hit' : 'miss' });
      return hit;
    } catch (e) {
      lookups.inc({ result: 'error' });
      this.warnOnce(e as Error);
      return false;
    }
  }

  async allow(patientId: string, userId: string) {
    if (!this.redis) return;
    try {
      await this.redis
        .multi()
        .hset(`access:${patientId}`, userId, '1')
        .expire(`access:${patientId}`, TTL_SECONDS)
        .exec();
    } catch (e) {
      this.warnOnce(e as Error);
    }
  }

  async forget(patientId: string) {
    if (!this.redis) return;
    try {
      await this.redis.del(`access:${patientId}`);
    } catch (e) {
      this.warnOnce(e as Error);
    }
  }

  async onApplicationShutdown() {
    await this.redis?.quit().catch(() => undefined);
  }

  private warnOnce(error: Error) {
    if (this.warned) return;
    this.warned = true;
    this.logger.warn(
      `access cache unavailable, using the database: ${error.message}`,
    );
    setTimeout(() => (this.warned = false), 60_000).unref();
  }
}
