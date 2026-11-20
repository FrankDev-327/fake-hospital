import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bool,
  bytes,
  check,
  createdAt,
  fk,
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

const UNITS = [
  'mg',
  'g',
  'mcg',
  'ml',
  'IU',
  'U',
  'tablet',
  'capsule',
  'drop',
  'puff',
];
const ROUTES = [
  'oral',
  'iv',
  'im',
  'sc',
  'topical',
  'inhaled',
  'rectal',
  'sublingual',
];
const list = (values: string[]) => values.map((v) => `'${v}'`).join(', ');

/**
 * Prescriptions. The protection trigger is raw SQL (not in the QueryRunner API): the order
 * itself (drug, dose, route, schedule, times, who) can never change; only an active
 * prescription can move to stopped / entered_in_error, filling stopped_by/at/stop_reason.
 */
export class CreatePrescriptions1795478700100 implements MigrationInterface {
  name = 'CreatePrescriptions1795478700100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'prescriptions',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('encounter_id'),
          uuid('patient_id'),
          uuid('medication_id'),
          uuid('prescribed_by'),
          { name: 'dose_amount', type: 'numeric', precision: 10, scale: 3 },
          text('dose_unit'),
          text('route'),
          { name: 'interval_hours', type: 'int', isNullable: true },
          bool('as_needed', { default: false }),
          bytes('instructions_enc', nullable),
          timestamp('starts_at', now),
          timestamp('ends_at', nullable),
          text('status', textDefault('active')),
          text('override_reason', nullable),
          uuid('stopped_by', nullable),
          timestamp('stopped_at', nullable),
          text('stop_reason', nullable),
          createdAt(),
          updatedAt(),
          version(),
        ],
        checks: [
          check('CHK_prescriptions_dose_amount', '"dose_amount" > 0'),
          check(
            'CHK_prescriptions_dose_unit',
            `"dose_unit" IN (${list(UNITS)})`,
          ),
          check('CHK_prescriptions_route', `"route" IN (${list(ROUTES)})`),
          check(
            'CHK_prescriptions_status',
            `"status" IN ('active', 'stopped', 'entered_in_error')`,
          ),
          check(
            'CHK_prescriptions_interval',
            '"interval_hours" IS NULL OR "interval_hours" BETWEEN 1 AND 168',
          ),
          check(
            'CHK_prescriptions_schedule',
            '"as_needed" OR "interval_hours" IS NOT NULL',
          ),
          check(
            'CHK_prescriptions_period',
            '"ends_at" IS NULL OR "ends_at" > "starts_at"',
          ),
          check(
            'CHK_prescriptions_stopped',
            `("status" = 'active') = ("stopped_at" IS NULL AND "stopped_by" IS NULL AND "stop_reason" IS NULL)`,
          ),
        ],
        indices: [
          // allergy/duplicate checks and "current meds" read the patient's active prescriptions
          index('IDX_prescriptions_patient_id_active', ['patient_id'], {
            where: `"status" = 'active'`,
          }),
          index('IDX_prescriptions_encounter_id', ['encounter_id']),
        ],
        foreignKeys: [fk('medication_id', 'medications')],
      }),
    );

    await queryRunner.query(`
      CREATE FUNCTION protect_prescription() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE'
           AND OLD.status = 'active'
           AND NEW.status IN ('stopped', 'entered_in_error')
           AND (NEW.encounter_id, NEW.patient_id, NEW.medication_id, NEW.prescribed_by,
                NEW.dose_amount, NEW.dose_unit, NEW.route, NEW.as_needed, NEW.starts_at, NEW.created_at)
               = (OLD.encounter_id, OLD.patient_id, OLD.medication_id, OLD.prescribed_by,
                OLD.dose_amount, OLD.dose_unit, OLD.route, OLD.as_needed, OLD.starts_at, OLD.created_at)
           AND NEW.interval_hours IS NOT DISTINCT FROM OLD.interval_hours
           AND NEW.ends_at IS NOT DISTINCT FROM OLD.ends_at
           AND NEW.instructions_enc IS NOT DISTINCT FROM OLD.instructions_enc
           AND NEW.override_reason IS NOT DISTINCT FROM OLD.override_reason
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'prescription % (%) can''t be changed: stop it and prescribe again (%)', OLD.id, OLD.status, TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_prescriptions_protect"
        BEFORE UPDATE OR DELETE ON "prescriptions"
        FOR EACH ROW EXECUTE FUNCTION protect_prescription()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('prescriptions');
    await queryRunner.query(`DROP FUNCTION protect_prescription()`);
  }
}
