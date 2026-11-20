import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  index,
  now,
  nullable,
  text,
  textDefault,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

export class CreatePatientKeysAndEncounters1795478600000 implements MigrationInterface {
  name = 'CreatePatientKeysAndEncounters1795478600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'patient_keys',
        columns: [
          { ...uuid('patient_id'), isPrimary: true },
          bytes('dek_enc'),
          createdAt(),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'encounters',
        columns: [
          // made by the app (uuidv7): the encrypted reason is bound to it
          { ...uuid('id'), isPrimary: true },
          uuid('patient_id'),
          uuid('doctor_id'),
          uuid('department_id', nullable),
          text('type'),
          text('status', textDefault('in_progress')),
          bytes('reason_enc', nullable),
          timestamp('started_at', now),
          timestamp('ended_at', nullable),
          createdAt(),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_encounters_type',
            `"type" IN ('outpatient', 'emergency', 'inpatient')`,
          ),
          check(
            'CHK_encounters_status',
            `"status" IN ('in_progress', 'finished', 'cancelled')`,
          ),
          check(
            'CHK_encounters_period',
            '"ended_at" IS NULL OR "ended_at" >= "started_at"',
          ),
          // open <=> no end time, both ways
          check(
            'CHK_encounters_ended_when_closed',
            `("status" = 'in_progress') = ("ended_at" IS NULL)`,
          ),
        ],
        indices: [
          index('IDX_encounters_patient_id_started_at', [
            'patient_id',
            'started_at',
          ]),
          index('IDX_encounters_doctor_id_open', ['doctor_id'], {
            where: `"status" = 'in_progress'`,
          }),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('encounters');
    await queryRunner.dropTable('patient_keys');
  }
}
