import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  accessDoctorNurseTable,
  accessDoctorPatientTable,
} from '@hospital/access';
import { patientKeysTable } from '@hospital/crypto';
import { index, nullable, text, timestamp, uuid } from '@hospital/db';
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

/** Local copies of clinical data, per-patient keys, outbox/inbox and the access copy. */
export class CreateCopiesKeysAndEventTables1795478700300 implements MigrationInterface {
  name = 'CreateCopiesKeysAndEventTables1795478700300';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'allergy_copy',
        columns: [
          { ...uuid('allergy_id'), isPrimary: true },
          uuid('patient_id'),
          text('atc_code', nullable),
          text('severity'),
          text('status'),
          { name: 'version', type: 'int' },
        ],
        indices: [index('IDX_allergy_copy_patient_id', ['patient_id'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'encounter_copy',
        columns: [
          { ...uuid('encounter_id'), isPrimary: true },
          uuid('patient_id'),
          text('type'),
          text('status'),
          { name: 'version', type: 'int' },
        ],
        indices: [index('IDX_encounter_copy_patient_id', ['patient_id'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'feed_state',
        columns: [
          { ...text('feed'), isPrimary: true },
          timestamp('last_event_at'),
        ],
      }),
    );
    await queryRunner.createTable(patientKeysTable());
    await queryRunner.createTable(outboxEventsTable());
    await queryRunner.createTable(processedEventsTable());
    await queryRunner.createTable(accessDoctorPatientTable());
    await queryRunner.createTable(accessDoctorNurseTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'access_doctor_nurse',
      'access_doctor_patient',
      'processed_events',
      'outbox_events',
      'patient_keys',
      'feed_state',
      'encounter_copy',
      'allergy_copy',
    ]) {
      await queryRunner.dropTable(table);
    }
  }
}
