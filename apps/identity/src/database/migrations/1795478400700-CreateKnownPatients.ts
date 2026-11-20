import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { timestamp, uuid } from '@hospital/db';
import { processedEventsTable } from '@hospital/events';

/** Identity now also consumes events (patient.registered): inbox table + the copy itself. */
export class CreateKnownPatients1795478400700 implements MigrationInterface {
  name = 'CreateKnownPatients1795478400700';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(processedEventsTable());
    await queryRunner.createTable(
      new Table({
        name: 'known_patients',
        columns: [
          { ...uuid('patient_id'), isPrimary: true },
          { name: 'mrn', type: 'bigint' },
          timestamp('registered_at'),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('known_patients');
    await queryRunner.dropTable('processed_events');
  }
}
