import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { index, nullable, text, timestamp, uuid } from '@hospital/db';
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

const int = (name: string) => ({ name, type: 'int' });

/** The reporting read model: facts without patients, plus outbox (audit) and inbox (dedupe). */
export class CreateFacts1795479000000 implements MigrationInterface {
  name = 'CreateFacts1795479000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'wards',
        columns: [
          { ...uuid('ward_id'), isPrimary: true },
          text('code'),
          text('name'),
          int('active_beds'),
          timestamp('event_at'),
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'admission_facts',
        columns: [
          { ...uuid('admission_id'), isPrimary: true },
          uuid('ward_id', nullable),
          text('status'),
          timestamp('admitted_at'),
          timestamp('discharged_at', nullable),
          int('version'),
        ],
        indices: [
          index('IDX_admission_facts_ward_status', ['ward_id', 'status']),
          index('IDX_admission_facts_admitted_at', ['admitted_at']),
          index('IDX_admission_facts_discharged_at', ['discharged_at']),
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'appointment_facts',
        columns: [
          { ...uuid('appointment_id'), isPrimary: true },
          uuid('doctor_id'),
          timestamp('starts_at'),
          text('visit_type'),
          text('status'),
          int('version'),
        ],
        indices: [
          index('IDX_appointment_facts_doctor_time', [
            'doctor_id',
            'starts_at',
          ]),
          index('IDX_appointment_facts_time', ['starts_at']),
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'critical_result_facts',
        columns: [
          { ...uuid('lab_result_id'), isPrimary: true },
          text('test_code'),
          text('flag'),
          timestamp('flagged_at'),
        ],
        indices: [index('IDX_critical_result_facts_time', ['flagged_at'])],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'diagnosis_facts',
        columns: [
          { ...uuid('diagnosis_id'), isPrimary: true },
          uuid('replaces_id', nullable),
          text('icd10_code'),
          text('rank'),
          text('status'),
          timestamp('diagnosed_at'),
        ],
        indices: [
          index('IDX_diagnosis_facts_time', ['diagnosed_at']),
          index('IDX_diagnosis_facts_replaces', ['replaces_id']),
        ],
      }),
    );
    await queryRunner.createTable(outboxEventsTable());
    await queryRunner.createTable(processedEventsTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of [
      'processed_events',
      'outbox_events',
      'diagnosis_facts',
      'critical_result_facts',
      'appointment_facts',
      'admission_facts',
      'wards',
    ]) {
      await queryRunner.dropTable(t);
    }
  }
}
