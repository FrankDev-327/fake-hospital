import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';

/**
 * Runs a read on a replica when there is one (DATABASE_REPLICA_URLS), else on the primary.
 *
 * Use it for reads that can be a few ms old: searches, lists. Not for:
 *   - anything inside a write transaction
 *   - a read right after a write by the same user (read-your-own-writes)
 *   - safety checks (allergies at prescribing, in clinical/medication)
 * Use primaryRead / a normal transaction for those.
 *
 * TypeORM picks a replica at random for each query runner and doesn't know if it's alive.
 * If the chosen replica can't be reached (down, restarting, network), the read runs again on
 * the primary: a replica read is only an optimization, so the primary is always a correct
 * answer. Only CONNECTION errors fall back; a real query error (bad SQL, constraint) is thrown.
 */
@Injectable()
export class ReplicaReads {
  private readonly logger = new Logger(ReplicaReads.name);
  private readonly hasReplica: boolean;

  constructor(private readonly dataSource: DataSource) {
    this.hasReplica =
      'replication' in dataSource.options && !!dataSource.options.replication;
  }

  async run<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (!this.hasReplica) return work(this.dataSource.manager);
    const runner = this.dataSource.createQueryRunner('slave');
    try {
      return await work(runner.manager);
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      this.logger.warn('replica unreachable, read falls back to the primary');
      return this.primary(work);
    } finally {
      await runner.release().catch(() => undefined);
    }
  }

  /** Always the primary (also when replicas exist). */
  async primary<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (!this.hasReplica) return work(this.dataSource.manager);
    const runner = this.dataSource.createQueryRunner('master');
    try {
      return await work(runner.manager);
    } finally {
      await runner.release();
    }
  }
}

/** Node socket errors and Postgres "server going away" codes (57P01-03 shutdown, 08xxx connection). */
const SOCKET_ERRORS = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
]);

function isConnectionError(error: unknown): boolean {
  const e = error as {
    code?: string;
    driverError?: { code?: string };
    message?: string;
  };
  const code = e?.driverError?.code ?? e?.code ?? '';
  if (
    SOCKET_ERRORS.has(code) ||
    code.startsWith('08') ||
    ['57P01', '57P02', '57P03'].includes(code)
  )
    return true;
  return /Connection terminated|connection timeout|timeout exceeded when trying to connect/i.test(
    e?.message ?? '',
  );
}
