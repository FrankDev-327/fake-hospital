import type { MigrationInterface, QueryRunner } from 'typeorm';
import { outboxEventsTable } from '@hospital/events';

export class CreateOutboxEvents1795478400500 implements MigrationInterface {
  name = 'CreateOutboxEvents1795478400500';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(outboxEventsTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('outbox_events');
  }
}
