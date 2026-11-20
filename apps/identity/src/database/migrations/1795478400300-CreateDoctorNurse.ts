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

/** Nurses assigned to doctors. The role-safe FKs make "a nurse in the doctor column" impossible. */
export class CreateDoctorNurse1795478400300 implements MigrationInterface {
  name = 'CreateDoctorNurse1795478400300';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'doctor_nurse',
        columns: [
          id(),
          createdAt(),
          uuid('doctor_id'),
          text('doctor_role', textDefault('doctor')),
          uuid('nurse_id'),
          text('nurse_role', textDefault('nurse')),
          timestamp('starts_at', now),
          timestamp('ends_at', nullable),
          uuid('assigned_by'),
        ],
        checks: [
          check('CHK_doctor_nurse_doctor_role', `"doctor_role" = 'doctor'`),
          check('CHK_doctor_nurse_nurse_role', `"nurse_role" = 'nurse'`),
          check(
            'CHK_doctor_nurse_period',
            '"ends_at" IS NULL OR "ends_at" > "starts_at"',
          ),
        ],
        indices: [
          // No duplicate active assignment of the same nurse to the same doctor.
          index('UQ_doctor_nurse_active', ['doctor_id', 'nurse_id'], {
            isUnique: true,
            where: '"ends_at" IS NULL',
          }),
          index('IDX_doctor_nurse_doctor_id', ['doctor_id']),
          index('IDX_doctor_nurse_nurse_id', ['nurse_id']),
          index('IDX_doctor_nurse_assigned_by', ['assigned_by']),
        ],
        foreignKeys: [
          staffRoleFk('doctor'),
          staffRoleFk('nurse'),
          fk('assigned_by', 'staff'),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('doctor_nurse');
  }
}
