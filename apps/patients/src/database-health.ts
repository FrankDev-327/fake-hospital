import { DataSource } from 'typeorm';
import { databaseHealthCheck } from '@hospital/db';

const hasReplica = (dataSource: DataSource) =>
  'replication' in dataSource.options && !!dataSource.options.replication;

const ping = async (dataSource: DataSource, mode: 'master' | 'slave') => {
  const runner = dataSource.createQueryRunner(mode);
  try {
    await runner.query('SELECT 1');
  } finally {
    await runner.release();
  }
};

/**
 * With a replica, losing the PRIMARY is "degraded", not "down": searches, lists and charts
 * header reads come from the replica, so reception keeps finding patients (read-only mode);
 * registration and edits fail until the primary is back. The status page says
 * patient_registration: degraded.
 * Losing the replica too (or having none) is down.
 */
export const patientsHealthChecks = [
  {
    name: 'primary',
    critical: false,
    inject: [DataSource],
    useFactory: (dataSource: DataSource) => async () => {
      if (hasReplica(dataSource)) await ping(dataSource, 'master');
      else await dataSource.query('SELECT 1');
    },
  },
  {
    name: 'replica',
    inject: [DataSource],
    useFactory: (dataSource: DataSource) => async () => {
      // no replica configured: the primary is the only database, so it is critical
      if (!hasReplica(dataSource))
        await databaseHealthCheck.useFactory(dataSource)();
      else await ping(dataSource, 'slave');
    },
  },
];
