import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  accessDoctorNurseTable,
  accessDoctorPatientTable,
} from '@hospital/access';
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

/** Access copy (to filter pushes), inbox (dedupe), outbox (audit records). */
export class CreateAccessCopy1795479100000 implements MigrationInterface {
  name = 'CreateAccessCopy1795479100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(accessDoctorPatientTable());
    await queryRunner.createTable(accessDoctorNurseTable());
    await queryRunner.createTable(processedEventsTable());
    await queryRunner.createTable(outboxEventsTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('outbox_events');
    await queryRunner.dropTable('processed_events');
    await queryRunner.dropTable('access_doctor_nurse');
    await queryRunner.dropTable('access_doctor_patient');
  }
}
