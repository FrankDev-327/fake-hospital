import { Injectable } from '@nestjs/common';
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
 */
@Injectable()
export class ReplicaReads {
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
    } finally {
      await runner.release();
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
