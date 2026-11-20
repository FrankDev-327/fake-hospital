import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  accessDoctorNurseTable,
  accessDoctorPatientTable,
} from '@hospital/access';
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

/** Outbox (publishes allergy events), inbox (dedupe) and the local access copy. */
export class CreateEventAndAccessTables1795478600500 implements MigrationInterface {
  name = 'CreateEventAndAccessTables1795478600500';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(outboxEventsTable());
    await queryRunner.createTable(processedEventsTable());
    await queryRunner.createTable(accessDoctorPatientTable());
    await queryRunner.createTable(accessDoctorNurseTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_doctor_nurse');
    await queryRunner.dropTable('access_doctor_patient');
    await queryRunner.dropTable('processed_events');
    await queryRunner.dropTable('outbox_events');
  }
}
