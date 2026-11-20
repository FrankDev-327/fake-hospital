import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  accessDoctorNurseTable,
  accessDoctorPatientTable,
} from '@hospital/access';
import {
  bool,
  check,
  createdAt,
  fk,
  id,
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
import { outboxEventsTable, processedEventsTable } from '@hospital/events';

/** Wards, rooms, beds, admissions, bed stays, discharge saga steps, copies, event tables. */
export class CreateAdmissions1795478900000 implements MigrationInterface {
  name = 'CreateAdmissions1795478900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'wards',
        columns: [
          id(),
          text('code'),
          text('name'),
          uuid('department_id', nullable),
          bool('is_active', { default: true }),
        ],
        indices: [index('UQ_wards_code', ['code'], { isUnique: true })],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'rooms',
        columns: [id(), uuid('ward_id'), text('code')],
        indices: [
          index('UQ_rooms_ward_code', ['ward_id', 'code'], { isUnique: true }),
        ],
        foreignKeys: [fk('ward_id', 'wards')],
      }),
    );
    await queryRunner.createTable(
      new Table({
        name: 'beds',
        columns: [
          id(),
          uuid('room_id'),
          text('code'),
          bool('is_active', { default: true }),
        ],
        indices: [
          index('UQ_beds_room_code', ['room_id', 'code'], { isUnique: true }),
        ],
        foreignKeys: [fk('room_id', 'rooms')],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'admissions',
        columns: [
          id(),
          uuid('patient_id'),
          uuid('encounter_id'),
          text('status', textDefault('active')),
          uuid('admitted_by'),
          { ...createdAt(), name: 'admitted_at' },
          uuid('discharge_requested_by', nullable),
          timestamp('discharge_requested_at', nullable),
          text('discharge_failure', nullable),
          timestamp('discharged_at', nullable),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_admissions_status',
            `"status" IN ('active', 'discharging', 'discharged')`,
          ),
          check(
            'CHK_admissions_discharged_at',
            `("status" = 'discharged') = ("discharged_at" IS NOT NULL)`,
          ),
        ],
        indices: [
          // one open admission per patient
          index('UQ_admissions_patient_open', ['patient_id'], {
            isUnique: true,
            where: `"status" IN ('active', 'discharging')`,
          }),
          index('UQ_admissions_encounter_id', ['encounter_id'], {
            isUnique: true,
          }),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'bed_stays',
        columns: [
          id(),
          uuid('admission_id'),
          uuid('bed_id'),
          timestamp('starts_at', now),
          timestamp('ends_at', nullable),
          uuid('moved_by'),
          text('reason', nullable),
        ],
        checks: [
          check(
            'CHK_bed_stays_period',
            '"ends_at" IS NULL OR "ends_at" >= "starts_at"',
          ),
        ],
        indices: [
          // one patient per bed, one bed per patient: database facts, not code checks
          index('UQ_bed_stays_bed_current', ['bed_id'], {
            isUnique: true,
            where: '"ends_at" IS NULL',
          }),
          index('UQ_bed_stays_admission_current', ['admission_id'], {
            isUnique: true,
            where: '"ends_at" IS NULL',
          }),
          index('IDX_bed_stays_admission_id', ['admission_id']),
        ],
        foreignKeys: [fk('admission_id', 'admissions'), fk('bed_id', 'beds')],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'discharge_steps',
        columns: [
          { ...uuid('admission_id'), isPrimary: true },
          { ...text('step'), isPrimary: true },
          text('status'),
          text('detail', nullable),
          createdAt(),
          updatedAt(),
        ],
        checks: [
          check(
            'CHK_discharge_steps_step',
            `"step" IN ('close_encounter', 'stop_medication')`,
          ),
          check(
            'CHK_discharge_steps_status',
            `"status" IN ('pending', 'done', 'failed')`,
          ),
        ],
        foreignKeys: [fk('admission_id', 'admissions')],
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

    await queryRunner.createTable(outboxEventsTable());
    await queryRunner.createTable(processedEventsTable());
    await queryRunner.createTable(accessDoctorPatientTable());
    await queryRunner.createTable(accessDoctorNurseTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of [
      'access_doctor_nurse',
      'access_doctor_patient',
      'processed_events',
      'outbox_events',
      'encounter_copy',
      'discharge_steps',
      'bed_stays',
      'admissions',
      'beds',
      'rooms',
      'wards',
    ]) {
      await queryRunner.dropTable(t);
    }
  }
}
