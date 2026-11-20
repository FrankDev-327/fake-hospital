import { DataSource } from 'typeorm';

/**
 * Readiness check for HealthModule.forRoot({ checks: [databaseHealthCheck] }).
 * Same shape as HealthCheckDefinition in @hospital/health (kept structural so libs/db doesn't
 * depend on the health lib).
 */
export const databaseHealthCheck = {
  name: 'database',
  inject: [DataSource],
  useFactory: (dataSource: DataSource) => () => dataSource.query('SELECT 1'),
};
