import 'dotenv/config';
import { DataSource } from 'typeorm';
import type { DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from '@hospital/db';
import { ENTITIES } from './src/database/entities/index.js';

/**
 * This service's database connection (each service has its own database and user). Used by
 * the Nest app (AppModule) and by the TypeORM CLI (pnpm migration:*), which loads dist/orm.js.
 */
export const dbdatasource: DataSourceOptions = {
  type: 'postgres',
  url: process.env.DATABASE_URL,
  namingStrategy: new SnakeNamingStrategy(),
  entities: ENTITIES, // explicit list, see src/database/entities/index.ts
  migrations: ['dist/src/database/migrations/*.js'],
  migrationsTransactionMode: 'each',
  synchronize: false,
  migrationsRun: false,
  logging: !['production', 'test'].includes(process.env.NODE_ENV ?? ''),
};

const dataSource = new DataSource(dbdatasource);
export default dataSource;
