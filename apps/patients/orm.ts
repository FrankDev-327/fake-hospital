import 'dotenv/config';
import { DataSource } from 'typeorm';
import type { DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from '@hospital/db';
import { ENTITIES } from './src/database/entities/index.js';

/**
 * The patients database. With DATABASE_REPLICA_URLS set (comma separated), TypeORM sends
 * writes and transactions to DATABASE_URL (primary) and can send reads to the replicas; the
 * code chooses replica reads explicitly (see patients/replica-reads.ts), because a replica is a
 * few ms behind and some reads must see the latest data.
 * Migrations always run on the primary.
 */
const replicas = (process.env.DATABASE_REPLICA_URLS ?? '')
  .split(',')
  .map((url) => url.trim())
  .filter(Boolean);

const common = {
  type: 'postgres' as const,
  namingStrategy: new SnakeNamingStrategy(),
  entities: ENTITIES, // explicit list, see src/database/entities/index.ts
  migrations: ['dist/src/database/migrations/*.js'],
  migrationsTransactionMode: 'each' as const,
  synchronize: false,
  migrationsRun: false,
  logging: !['production', 'test'].includes(process.env.NODE_ENV ?? ''),
};

export const dbdatasource: DataSourceOptions =
  replicas.length > 0
    ? {
        ...common,
        replication: {
          master: { url: process.env.DATABASE_URL },
          slaves: replicas.map((url) => ({ url })),
        },
      }
    : { ...common, url: process.env.DATABASE_URL };

const dataSource = new DataSource(dbdatasource);
export default dataSource;
