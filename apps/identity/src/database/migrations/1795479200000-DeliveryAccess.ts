import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  check,
  createdAt,
  fk,
  id,
  index,
  now,
  staffRoleFk,
  text,
  textDefault,
  timestamp,
  uuid,
} from '@hospital/db';

/**
 * Births: the delivery team sees the newborn for its first hour.
 *   - doctor_patient gets kind 'delivery' (time-limited like every kind except primary)
 *   - nurse_patient: a nurse's OWN access to a patient, not through a doctor. Only 'delivery'
 *     for now, always with an end. Without it a nurse who helped with the birth but works
 *     for another doctor would see nothing about the baby.
 */
export class DeliveryAccess1795479200000 implements MigrationInterface {
  name = 'DeliveryAccess1795479200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_kind',
    );
    await queryRunner.createCheckConstraint(
      'doctor_patient',
      check(
        'CHK_doctor_patient_kind',
        `"kind" IN ('primary', 'shared', 'emergency', 'delivery')`,
      ),
    );

    await queryRunner.createTable(
      new Table({
        name: 'nurse_patient',
        columns: [
          id(),
          createdAt(),
          uuid('patient_id'),
          uuid('nurse_id'),
          text('nurse_role', textDefault('nurse')),
          text('kind'),
          timestamp('starts_at', now),
          timestamp('ends_at'),
          uuid('assigned_by'),
        ],
        checks: [
          check('CHK_nurse_patient_nurse_role', `"nurse_role" = 'nurse'`),
          check('CHK_nurse_patient_kind', `"kind" IN ('delivery')`),
          check('CHK_nurse_patient_period', '"ends_at" > "starts_at"'),
        ],
        indices: [
          index('IDX_nurse_patient_patient_id', ['patient_id']),
          index('IDX_nurse_patient_nurse_id', ['nurse_id']),
          index('IDX_nurse_patient_assigned_by', ['assigned_by']),
        ],
        foreignKeys: [staffRoleFk('nurse'), fk('assigned_by', 'staff')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('nurse_patient');
    // only possible while no delivery rows exist
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_kind',
    );
    await queryRunner.createCheckConstraint(
      'doctor_patient',
      check(
        'CHK_doctor_patient_kind',
        `"kind" IN ('primary', 'shared', 'emergency')`,
      ),
    );
  }
}
