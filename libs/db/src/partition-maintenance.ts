import { Logger } from '@nestjs/common';
import type {
  FactoryProvider,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource } from 'typeorm';

const EVERY_MS = 12 * 3600_000;
const MONTHS_AHEAD = 2;

/**
 * Keeps monthly partitions ready for tables partitioned BY RANGE on a timestamp (audit_events,
 * observations). Creates this month's and the next 2 months' partitions if missing, at startup
 * and every 12 h, so rows never fall into the DEFAULT partition.
 *
 * Why ahead of time: once the DEFAULT partition holds rows for a month, creating that month's
 * partition fails (Postgres would have to move them). So the job must always be ahead.
 * Partition name: <table>_YYYY_MM. Only one copy of the service does it at a time (advisory
 * lock); IF NOT EXISTS makes it safe to repeat. Old months are dropped by a retention job (later).
 */
class PartitionMaintenance
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger('PartitionMaintenance');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly dataSource: DataSource,
    private readonly tables: string[],
  ) {}

  onApplicationBootstrap() {
    void this.run();
    this.timer = setInterval(() => void this.run(), EVERY_MS);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async run() {
    for (const table of this.tables) {
      try {
        await this.dataSource.transaction(async (m) => {
          const [{ locked }] = (await m.query(
            `SELECT pg_try_advisory_xact_lock(hashtext('partitions:' || $1)) AS locked`,
            [table],
          )) as { locked: boolean }[];
          if (!locked) return;
          await m.query(
            `DO $$
             DECLARE
               month_start date := date_trunc('month', now())::date;
               p_from date;
               p_to date;
             BEGIN
               FOR i IN 0..${MONTHS_AHEAD} LOOP
                 p_from := (month_start + make_interval(months => i))::date;
                 p_to := (month_start + make_interval(months => i + 1))::date;
                 EXECUTE format(
                   'CREATE TABLE IF NOT EXISTS %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
                   '${table}_' || to_char(p_from, 'YYYY_MM'), '${table}', p_from, p_to
                 );
               END LOOP;
             END
             $$`,
          );
        });
      } catch (error) {
        this.logger.error(
          `partitions for ${table} not created: ${(error as Error).message}`,
        );
      }
    }
  }
}

/**
 * providers: [partitionMaintenance(['observations'])]
 * Table names come from code, never from input (they are put into SQL).
 */
export const partitionMaintenance = (tables: string[]): FactoryProvider => {
  for (const t of tables) {
    if (!/^[a-z_][a-z0-9_]*$/.test(t))
      throw new Error(`bad table name for partitions: ${t}`);
  }
  return {
    provide: PartitionMaintenance,
    inject: [DataSource],
    useFactory: (dataSource: DataSource) =>
      new PartitionMaintenance(dataSource, tables),
  };
};
