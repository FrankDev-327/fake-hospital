import { Table, TableForeignKey } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  fk,
  index,
  nullable,
  text,
  uuid,
} from '@hospital/db';

/**
 * Diagnoses are append-only: the trigger is raw SQL (the QueryRunner API can't create
 * functions or triggers). A change is a new row with replaces_id.
 */
export class CreateDiagnoses1795478600200 implements MigrationInterface {
  name = 'CreateDiagnoses1795478600200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'diagnoses',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('encounter_id'),
          uuid('patient_id'),
          text('icd10_code'),
          text('rank'),
          text('status'),
          bytes('note_enc', nullable),
          uuid('replaces_id', nullable),
          uuid('diagnosed_by'),
          { ...createdAt(), name: 'diagnosed_at' },
        ],
        checks: [
          check('CHK_diagnoses_rank', `"rank" IN ('primary', 'secondary')`),
          check(
            'CHK_diagnoses_status',
            `"status" IN ('provisional', 'confirmed', 'resolved', 'entered_in_error')`,
          ),
        ],
        indices: [
          index('IDX_diagnoses_patient_id', ['patient_id']),
          index('IDX_diagnoses_encounter_id', ['encounter_id']),
          // each diagnosis can be replaced once: the history is a straight line
          index('UQ_diagnoses_replaces_id', ['replaces_id'], {
            isUnique: true,
            where: '"replaces_id" IS NOT NULL',
          }),
        ],
        foreignKeys: [
          fk('encounter_id', 'encounters'),
          fk('replaces_id', 'diagnoses'),
          new TableForeignKey({
            columnNames: ['icd10_code'],
            referencedTableName: 'icd10_codes',
            referencedColumnNames: ['code'],
            onDelete: 'RESTRICT',
            onUpdate: 'NO ACTION',
          }),
        ],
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
      CREATE TRIGGER "trg_diagnoses_append_only"
        BEFORE UPDATE OR DELETE ON "diagnoses"
        FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('diagnoses'); // drops the trigger too
    await queryRunner.query(`DROP FUNCTION reject_append_only_change()`);
  }
}
