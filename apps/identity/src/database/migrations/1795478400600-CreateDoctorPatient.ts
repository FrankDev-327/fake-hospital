import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  check,
  createdAt,
  fk,
  id,
  index,
  now,
  nullable,
  staffRoleFk,
  text,
  textDefault,
  timestamp,
  uuid,
} from '@hospital/db';

/** Doctor ↔ patient assignments: the base of "a doctor sees only their own patients". */
export class CreateDoctorPatient1795478400600 implements MigrationInterface {
  name = 'CreateDoctorPatient1795478400600';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'doctor_patient',
        columns: [
          id(),
          createdAt(),
          uuid('patient_id'),
          uuid('doctor_id'),
          text('doctor_role', textDefault('doctor')),
          text('kind'),
          text('reason', nullable),
          timestamp('starts_at', now),
          timestamp('ends_at', nullable),
          uuid('assigned_by'),
        ],
        checks: [
          check('CHK_doctor_patient_doctor_role', `"doctor_role" = 'doctor'`),
          check('CHK_doctor_patient_kind', `"kind" IN ('primary', 'shared')`),
          check(
            'CHK_doctor_patient_period',
            '"ends_at" IS NULL OR "ends_at" > "starts_at"',
          ),
          check(
            'CHK_doctor_patient_shared_ends',
            `"kind" <> 'shared' OR "ends_at" IS NOT NULL`,
          ),
        ],
        indices: [
          // One active main doctor per patient.
          index('UQ_doctor_patient_active_primary', ['patient_id'], {
            isUnique: true,
            where: `"kind" = 'primary' AND "ends_at" IS NULL`,
          }),
          // "My patients" for a doctor.
          index('IDX_doctor_patient_doctor_id_active', ['doctor_id'], {
            where: '"ends_at" IS NULL',
          }),
          index('IDX_doctor_patient_patient_id', ['patient_id']),
          index('IDX_doctor_patient_doctor_id', ['doctor_id']),
          index('IDX_doctor_patient_assigned_by', ['assigned_by']),
        ],
        foreignKeys: [staffRoleFk('doctor'), fk('assigned_by', 'staff')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('doctor_patient');
  }
}
