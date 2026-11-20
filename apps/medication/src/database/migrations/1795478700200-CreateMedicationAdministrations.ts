import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  fk,
  index,
  nullable,
  text,
  timestamp,
  uuid,
} from '@hospital/db';

/** Doses (digital MAR). Append-only: the trigger is raw SQL (not in the QueryRunner API). */
export class CreateMedicationAdministrations1795478700200 implements MigrationInterface {
  name = 'CreateMedicationAdministrations1795478700200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'medication_administrations',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('prescription_id'),
          uuid('patient_id'),
          uuid('administered_by'),
          text('status'),
          {
            name: 'dose_amount',
            type: 'numeric',
            precision: 10,
            scale: 3,
            isNullable: true,
          },
          text('dose_unit', nullable),
          timestamp('scheduled_for', nullable),
          timestamp('administered_at'),
          bytes('note_enc', nullable),
          uuid('idempotency_key'),
          createdAt(),
        ],
        checks: [
          check(
            'CHK_medication_administrations_status',
            `"status" IN ('given', 'skipped', 'refused')`,
          ),
          // a given dose says how much; skipped/refused don't
          check(
            'CHK_medication_administrations_dose',
            `("status" = 'given') = ("dose_amount" IS NOT NULL AND "dose_unit" IS NOT NULL)`,
          ),
          check(
            'CHK_medication_administrations_dose_amount',
            '"dose_amount" IS NULL OR "dose_amount" > 0',
          ),
          // skipped/refused always say why
          check(
            'CHK_medication_administrations_note',
            `"status" = 'given' OR "note_enc" IS NOT NULL`,
          ),
        ],
        indices: [
          // a double tap / retry with the same key is one dose
          index(
            'UQ_medication_administrations_idempotency_key',
            ['idempotency_key'],
            { isUnique: true },
          ),
          index('IDX_medication_administrations_prescription_time', [
            'prescription_id',
            'administered_at',
          ]),
          index('IDX_medication_administrations_patient_id', ['patient_id']),
        ],
        foreignKeys: [fk('prescription_id', 'prescriptions')],
      }),
    );

    await queryRunner.query(`
      CREATE FUNCTION reject_append_only_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_medication_administrations_append_only"
        BEFORE UPDATE OR DELETE ON "medication_administrations"
        FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('medication_administrations');
    await queryRunner.query(`DROP FUNCTION reject_append_only_change()`);
  }
}
