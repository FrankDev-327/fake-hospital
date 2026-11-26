import { Table, TableColumn } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { accessNursePatientTable } from '@hospital/access';
import {
  check,
  createdAt,
  fk,
  id,
  index,
  now,
  nullable,
  oneOf,
  text,
  textDefault,
  timestamp,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

const WARD_KINDS = ['general', 'delivery', 'maternity', 'nursery', 'nicu'];

/**
 * Births. Raw SQL only for the append-only trigger on delivery_team (the API can't create
 * functions or triggers). Everything else through the QueryRunner API.
 *
 *   wards.kind          delivery = rađaonica, maternity = mothers after birth (babies room in
 *                       with them), nursery, nicu
 *   deliveries          one labor: in_labor -> delivered | cancelled (false alarm)
 *   delivery_team       who helped (doctors, nurses). A legal record: never changed or deleted
 *   births              one row per baby: its patient id, cot admission, saga state
 *   birth_steps         saga progress per baby (register_patient, grant_access, open_encounter)
 *   access_nurse_patient  local copy of the nurses' own (delivery team) access
 */
export class Deliveries1795479200600 implements MigrationInterface {
  name = 'Deliveries1795479200600';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumn(
      'wards',
      new TableColumn(text('kind', textDefault('general'))),
    );
    await queryRunner.createCheckConstraint(
      'wards',
      check('CHK_wards_kind', oneOf('kind', WARD_KINDS)),
    );

    await queryRunner.createTable(
      new Table({
        name: 'deliveries',
        columns: [
          id(),
          uuid('mother_patient_id'),
          uuid('mother_admission_id'),
          text('status', textDefault('in_labor')),
          uuid('started_by'),
          timestamp('started_at', now),
          timestamp('delivered_at', nullable),
          timestamp('cancelled_at', nullable),
          text('cancel_reason', nullable),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_deliveries_status',
            oneOf('status', ['in_labor', 'delivered', 'cancelled']),
          ),
          check(
            'CHK_deliveries_delivered_at',
            `("status" = 'delivered') = ("delivered_at" IS NOT NULL)`,
          ),
          check(
            'CHK_deliveries_cancelled',
            `("status" = 'cancelled') = ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)`,
          ),
        ],
        indices: [
          // one labor at a time per mother
          index('UQ_deliveries_mother_in_labor', ['mother_patient_id'], {
            isUnique: true,
            where: `"status" = 'in_labor'`,
          }),
          index('IDX_deliveries_mother_patient_id', ['mother_patient_id']),
          index('IDX_deliveries_mother_admission_id', ['mother_admission_id']),
          // "who is in labor now"
          index('IDX_deliveries_in_labor', ['started_at'], {
            where: `"status" = 'in_labor'`,
          }),
        ],
        foreignKeys: [fk('mother_admission_id', 'admissions')],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'delivery_team',
        columns: [
          { ...uuid('delivery_id'), isPrimary: true },
          { ...uuid('staff_id'), isPrimary: true },
          text('role'),
          uuid('added_by'),
          { ...createdAt(), name: 'added_at' },
        ],
        checks: [
          check('CHK_delivery_team_role', oneOf('role', ['doctor', 'nurse'])),
        ],
        indices: [index('IDX_delivery_team_staff_id', ['staff_id'])],
        foreignKeys: [fk('delivery_id', 'deliveries')],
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
      CREATE TRIGGER "trg_delivery_team_append_only"
        BEFORE UPDATE OR DELETE ON "delivery_team"
        FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()
    `);

    await queryRunner.createTable(
      new Table({
        name: 'births',
        columns: [
          { ...uuid('baby_patient_id'), isPrimary: true },
          uuid('delivery_id'),
          { name: 'birth_order', type: 'int' },
          text('sex'),
          timestamp('born_at'),
          uuid('primary_doctor_id'),
          uuid('baby_admission_id'),
          text('status', textDefault('registering')),
          text('failure', nullable),
          uuid('registered_by'),
          createdAt(),
          updatedAt(),
        ],
        checks: [
          check('CHK_births_birth_order', `"birth_order" >= 1`),
          check('CHK_births_sex', oneOf('sex', ['female', 'male', 'unknown'])),
          check(
            'CHK_births_status',
            oneOf('status', ['registering', 'ready', 'failed']),
          ),
          check(
            'CHK_births_failure',
            `("status" = 'failed') = ("failure" IS NOT NULL)`,
          ),
        ],
        indices: [
          index('UQ_births_delivery_order', ['delivery_id', 'birth_order'], {
            isUnique: true,
          }),
          index('UQ_births_baby_admission_id', ['baby_admission_id'], {
            isUnique: true,
          }),
        ],
        foreignKeys: [
          fk('delivery_id', 'deliveries'),
          fk('baby_admission_id', 'admissions'),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'birth_steps',
        columns: [
          { ...uuid('baby_patient_id'), isPrimary: true },
          { ...text('step'), isPrimary: true },
          text('status'),
          text('detail', nullable),
          createdAt(),
          updatedAt(),
        ],
        checks: [
          check(
            'CHK_birth_steps_step',
            oneOf('step', [
              'register_patient',
              'grant_access',
              'open_encounter',
            ]),
          ),
          check(
            'CHK_birth_steps_status',
            oneOf('status', ['pending', 'done', 'failed', 'timed_out']),
          ),
        ],
        indices: [
          // the timeout sweep looks only at open steps
          index('IDX_birth_steps_pending', ['updated_at'], {
            where: `"status" = 'pending'`,
          }),
        ],
        foreignKeys: [
          {
            columnNames: ['baby_patient_id'],
            referencedTableName: 'births',
            referencedColumnNames: ['baby_patient_id'],
            onDelete: 'RESTRICT',
          },
        ],
      }),
    );

    await queryRunner.createTable(accessNursePatientTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_nurse_patient');
    await queryRunner.dropTable('birth_steps');
    await queryRunner.dropTable('births');
    await queryRunner.dropTable('delivery_team'); // drops its trigger too
    await queryRunner.query(`DROP FUNCTION reject_append_only_change()`);
    await queryRunner.dropTable('deliveries');
    await queryRunner.dropCheckConstraint('wards', 'CHK_wards_kind');
    await queryRunner.dropColumn('wards', 'kind');
  }
}
