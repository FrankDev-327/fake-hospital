import { Table, TableForeignKey } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  fk,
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
 * Starter lab catalog: LOINC codes, one adult reference range, critical limits where labs
 * usually phone the doctor. Simplified on purpose; a real install imports its lab's catalog.
 * [code, name, unit, refLow, refHigh, criticalLow, criticalHigh]
 */
const TESTS: [
  string,
  string,
  string,
  number | null,
  number | null,
  number | null,
  number | null,
][] = [
  ['718-7', 'Hemoglobin', 'g/L', 120, 160, 70, 200],
  ['6690-2', 'Leukocytes', '10^9/L', 4, 10, 2, 30],
  ['777-3', 'Platelets', '10^9/L', 150, 400, 20, 1000],
  ['2951-2', 'Sodium', 'mmol/L', 135, 145, 120, 160],
  ['2823-3', 'Potassium', 'mmol/L', 3.5, 5.1, 2.5, 6.5],
  ['2160-0', 'Creatinine', 'umol/L', 60, 110, null, null],
  ['3094-0', 'Urea', 'mmol/L', 2.5, 7.5, null, null],
  ['2345-7', 'Glucose', 'mmol/L', 3.9, 6.1, 2.5, 25],
  ['1988-5', 'C-reactive protein', 'mg/L', 0, 5, null, null],
  ['6301-6', 'INR', 'ratio', 0.8, 1.2, null, 5],
  ['1742-6', 'ALT', 'U/L', 0, 41, null, null],
  ['4548-4', 'HbA1c', '%', 4, 6, null, null],
  ['2524-7', 'Lactate', 'mmol/L', 0.5, 2.2, null, 4],
  ['10839-9', 'Troponin I', 'ng/L', 0, 26, null, null],
];

/** Lab. Raw SQL only for the append-only trigger on lab_results. */
export class CreateLab1795478600700 implements MigrationInterface {
  name = 'CreateLab1795478600700';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const num = (name: string) => ({ name, type: 'numeric', isNullable: true });
    await queryRunner.createTable(
      new Table({
        name: 'lab_tests',
        columns: [
          { ...text('code'), isPrimary: true },
          text('name'),
          text('unit'),
          num('ref_low'),
          num('ref_high'),
          num('critical_low'),
          num('critical_high'),
        ],
      }),
    );
    await queryRunner.manager
      .createQueryBuilder()
      .insert()
      .into('lab_tests')
      .values(
        TESTS.map(([code, name, unit, refLow, refHigh, critLow, critHigh]) => ({
          code,
          name,
          unit,
          refLow, // entity property names (see medications seed)
          refHigh,
          criticalLow: critLow,
          criticalHigh: critHigh,
        })),
      )
      .execute();

    await queryRunner.createTable(
      new Table({
        name: 'lab_orders',
        columns: [
          id(),
          uuid('encounter_id'),
          uuid('patient_id'),
          uuid('ordered_by'),
          text('priority'),
          text('status', textDefault('ordered')),
          { ...createdAt(), name: 'ordered_at' },
          timestamp('collected_at', nullable),
          uuid('collected_by', nullable),
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_lab_orders_priority',
            `"priority" IN ('routine', 'urgent')`,
          ),
          check(
            'CHK_lab_orders_status',
            `"status" IN ('ordered', 'collected', 'resulted', 'cancelled')`,
          ),
          check(
            'CHK_lab_orders_collected',
            `"status" IN ('ordered', 'cancelled') OR "collected_at" IS NOT NULL`,
          ),
        ],
        indices: [
          index('IDX_lab_orders_patient_id', ['patient_id']),
          // the lab's worklist: open orders, urgent first, oldest first
          index(
            'IDX_lab_orders_worklist',
            ['status', 'priority', 'ordered_at'],
            {
              where: `"status" IN ('ordered', 'collected')`,
            },
          ),
        ],
        foreignKeys: [fk('encounter_id', 'encounters')],
      }),
    );

    const testFk = () =>
      new TableForeignKey({
        columnNames: ['test_code'],
        referencedTableName: 'lab_tests',
        referencedColumnNames: ['code'],
        onDelete: 'RESTRICT',
        onUpdate: 'NO ACTION',
      });
    await queryRunner.createTable(
      new Table({
        name: 'lab_order_tests',
        columns: [
          { ...uuid('lab_order_id'), isPrimary: true },
          { ...text('test_code'), isPrimary: true },
        ],
        foreignKeys: [fk('lab_order_id', 'lab_orders'), testFk()],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'lab_results',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('lab_order_id'),
          uuid('patient_id'),
          text('test_code'),
          bytes('value_enc', nullable),
          bytes('value_text_enc', nullable),
          text('unit'),
          text('flag', nullable),
          uuid('corrects_id', nullable),
          text('correction_reason', nullable),
          uuid('resulted_by'),
          { ...createdAt(), name: 'resulted_at' },
        ],
        checks: [
          check(
            'CHK_lab_results_value',
            '"value_enc" IS NOT NULL OR "value_text_enc" IS NOT NULL',
          ),
          check(
            'CHK_lab_results_flag',
            `"flag" IS NULL OR "flag" IN ('normal', 'low', 'high', 'critical_low', 'critical_high')`,
          ),
          check(
            'CHK_lab_results_correction',
            '"corrects_id" IS NULL OR "correction_reason" IS NOT NULL',
          ),
        ],
        indices: [
          index('IDX_lab_results_lab_order_id', ['lab_order_id']),
          // a test's trend for one patient
          index('IDX_lab_results_patient_test_time', [
            'patient_id',
            'test_code',
            'resulted_at',
          ]),
          index('UQ_lab_results_corrects_id', ['corrects_id'], {
            isUnique: true,
            where: '"corrects_id" IS NOT NULL',
          }),
        ],
        foreignKeys: [
          fk('lab_order_id', 'lab_orders'),
          testFk(),
          fk('corrects_id', 'lab_results'),
        ],
      }),
    );

    await queryRunner.createTable(
      new Table({
        name: 'critical_result_acks',
        columns: [
          { ...uuid('lab_result_id'), isPrimary: true },
          uuid('acknowledged_by'),
          { ...createdAt(), name: 'acknowledged_at' },
        ],
        foreignKeys: [fk('lab_result_id', 'lab_results')],
      }),
    );

    // reject_append_only_change() already exists (diagnoses migration)
    await queryRunner.query(`
      CREATE TRIGGER "trg_lab_results_append_only"
        BEFORE UPDATE OR DELETE ON "lab_results"
        FOR EACH ROW EXECUTE FUNCTION reject_append_only_change()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('critical_result_acks');
    await queryRunner.dropTable('lab_results');
    await queryRunner.dropTable('lab_order_tests');
    await queryRunner.dropTable('lab_orders');
    await queryRunner.dropTable('lab_tests');
  }
}
