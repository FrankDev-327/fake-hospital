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
  textDefault,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

/**
 * Clinical notes. The protection trigger is raw SQL (functions/triggers aren't in the
 * QueryRunner API). It enforces in the database what the code also enforces:
 *   - a draft can be edited or deleted (discarded)
 *   - once signed, nothing changes except status signed -> amended | entered_in_error
 *     (with error_reason), and the row can't be deleted
 */
export class CreateClinicalNotes1795478600300 implements MigrationInterface {
  name = 'CreateClinicalNotes1795478600300';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'clinical_notes',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('encounter_id'),
          uuid('patient_id'),
          uuid('author_id'),
          text('type'),
          text('status', textDefault('draft')),
          bytes('body_enc'),
          uuid('amends_id', nullable),
          text('amend_reason', nullable),
          text('error_reason', nullable),
          timestamp('signed_at', nullable),
          createdAt(),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_clinical_notes_type',
            `"type" IN ('soap', 'nursing', 'procedure', 'discharge')`,
          ),
          check(
            'CHK_clinical_notes_status',
            `"status" IN ('draft', 'signed', 'amended', 'entered_in_error')`,
          ),
          check(
            'CHK_clinical_notes_signed_at',
            `("status" = 'draft') = ("signed_at" IS NULL)`,
          ),
          check(
            'CHK_clinical_notes_amend_reason',
            '"amends_id" IS NULL OR "amend_reason" IS NOT NULL',
          ),
          check(
            'CHK_clinical_notes_error_reason',
            `"status" <> 'entered_in_error' OR "error_reason" IS NOT NULL`,
          ),
        ],
        indices: [
          index('IDX_clinical_notes_patient_id_created_at', [
            'patient_id',
            'created_at',
          ]),
          index('IDX_clinical_notes_encounter_id', ['encounter_id']),
          index('UQ_clinical_notes_amends_id', ['amends_id'], {
            isUnique: true,
            where: '"amends_id" IS NOT NULL',
          }),
        ],
        foreignKeys: [
          fk('encounter_id', 'encounters'),
          fk('amends_id', 'clinical_notes'),
        ],
      }),
    );

    await queryRunner.query(`
      CREATE FUNCTION protect_signed_note() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status = 'draft' THEN
          IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
          RETURN NEW;
        END IF;
        IF TG_OP = 'UPDATE'
           AND OLD.status = 'signed'
           AND NEW.status IN ('amended', 'entered_in_error')
           AND NEW.body_enc = OLD.body_enc
           AND NEW.encounter_id = OLD.encounter_id
           AND NEW.patient_id = OLD.patient_id
           AND NEW.author_id = OLD.author_id
           AND NEW.type = OLD.type
           AND NEW.signed_at = OLD.signed_at
           AND NEW.created_at = OLD.created_at
           AND NEW.amends_id IS NOT DISTINCT FROM OLD.amends_id
           AND NEW.amend_reason IS NOT DISTINCT FROM OLD.amend_reason
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'clinical note % is %: it can no longer be changed (%)', OLD.id, OLD.status, TG_OP
          USING ERRCODE = 'restrict_violation';
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_clinical_notes_protect"
        BEFORE UPDATE OR DELETE ON "clinical_notes"
        FOR EACH ROW EXECUTE FUNCTION protect_signed_note()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('clinical_notes');
    await queryRunner.query(`DROP FUNCTION protect_signed_note()`);
  }
}
