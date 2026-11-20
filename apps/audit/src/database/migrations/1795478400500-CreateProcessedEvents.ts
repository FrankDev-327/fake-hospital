import type { MigrationInterface, QueryRunner } from 'typeorm';
import { processedEventsTable } from '@hospital/events';

export class CreateProcessedEvents1795478400500 implements MigrationInterface {
  name = 'CreateProcessedEvents1795478400500';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(processedEventsTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('processed_events');
  }
}
