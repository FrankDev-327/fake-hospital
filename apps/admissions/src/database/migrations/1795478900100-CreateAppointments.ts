import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bool,
  check,
  createdAt,
  id,
  index,
  nullable,
  text,
  textDefault,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

/**
 * Appointments. Raw SQL only where the QueryRunner API can't:
 *   - CREATE EXTENSION btree_gist (uuid equality inside a GiST index)
 *   - the two EXCLUDE constraints: no overlapping BOOKED appointments per doctor, per patient
 * Everything else through the API.
 */
export class CreateAppointments1795478900100 implements MigrationInterface {
  name = 'CreateAppointments1795478900100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'doctor_availability',
        columns: [
          id(),
          uuid('doctor_id'),
          { name: 'weekday', type: 'smallint' },
          { name: 'start_time', type: 'time' },
          { name: 'end_time', type: 'time' },
          { name: 'slot_minutes', type: 'int' },
          { name: 'valid_from', type: 'date' },
          { name: 'valid_to', type: 'date', isNullable: true },
          uuid('created_by'),
          createdAt(),
        ],
        checks: [
          check('CHK_doctor_availability_weekday', '"weekday" BETWEEN 1 AND 7'),
          check('CHK_doctor_availability_times', '"end_time" > "start_time"'),
          check(
            'CHK_doctor_availability_slot',
            '"slot_minutes" BETWEEN 5 AND 240',
          ),
          check(
            'CHK_doctor_availability_validity',
            '"valid_to" IS NULL OR "valid_to" >= "valid_from"',
          ),
        ],
        indices: [
          index('IDX_doctor_availability_doctor', ['doctor_id', 'weekday']),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'appointments',
        columns: [
          id(),
          uuid('patient_id'),
          uuid('doctor_id'),
          timestamp('starts_at'),
          timestamp('ends_at'),
          text('visit_type'),
          text('status', textDefault('booked')),
          uuid('booked_by'),
          uuid('cancelled_by', nullable),
          timestamp('cancelled_at', nullable),
          text('cancel_reason', nullable),
          createdAt(),
          updatedAt(),
          version(),
        ],
        checks: [
          check('CHK_appointments_period', '"ends_at" > "starts_at"'),
          check(
            'CHK_appointments_visit_type',
            `"visit_type" IN ('first_visit', 'follow_up', 'procedure', 'results')`,
          ),
          check(
            'CHK_appointments_status',
            `"status" IN ('booked', 'cancelled', 'completed', 'no_show')`,
          ),
          check(
            'CHK_appointments_cancelled',
            `("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)`,
          ),
        ],
        indices: [
          index('IDX_appointments_doctor_time', ['doctor_id', 'starts_at']),
          index('IDX_appointments_patient_time', ['patient_id', 'starts_at']),
        ],
      }),
    );

    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS btree_gist`);
    // [) ranges: 09:00-09:20 and 09:20-09:40 touch but don't overlap
    await queryRunner.query(`
      ALTER TABLE "appointments" ADD CONSTRAINT "EXC_appointments_doctor_no_overlap"
        EXCLUDE USING gist ("doctor_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&)
        WHERE ("status" = 'booked')
    `);
    await queryRunner.query(`
      ALTER TABLE "appointments" ADD CONSTRAINT "EXC_appointments_patient_no_overlap"
        EXCLUDE USING gist ("patient_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&)
        WHERE ("status" = 'booked')
    `);

    await queryRunner.createTable(
      new Table({
        name: 'known_patients',
        columns: [
          { ...uuid('patient_id'), isPrimary: true },
          timestamp('registered_at'),
        ],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'staff_copy',
        columns: [
          { ...uuid('staff_id'), isPrimary: true },
          text('role'),
          bool('is_active'),
          { name: 'version', type: 'int' },
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('staff_copy');
    await queryRunner.dropTable('known_patients');
    await queryRunner.dropTable('appointments'); // constraints go with it
    await queryRunner.dropTable('doctor_availability');
    // btree_gist stays: dropping an extension other objects may use is not safe to undo
  }
}
