import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { check, createdAt, fk, nullable, text, uuid } from '@hospital/db';

/**
 * Break-the-glass: emergency access is a doctor_patient row of kind 'emergency' (so every
 * service's access copy handles it with no change), always time-limited, plus admin reviews.
 */
export class BreakTheGlass1795478400800 implements MigrationInterface {
  name = 'BreakTheGlass1795478400800';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_kind',
    );
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_shared_ends',
    );
    await queryRunner.createCheckConstraints('doctor_patient', [
      check(
        'CHK_doctor_patient_kind',
        `"kind" IN ('primary', 'shared', 'emergency')`,
      ),
      // everything except the main doctor ends by itself
      check(
        'CHK_doctor_patient_time_limited',
        `"kind" = 'primary' OR "ends_at" IS NOT NULL`,
      ),
    ]);
    await queryRunner.createTable(
      new Table({
        name: 'break_glass_reviews',
        columns: [
          { ...uuid('assignment_id'), isPrimary: true },
          text('outcome'),
          text('note', nullable),
          uuid('reviewed_by'),
          { ...createdAt(), name: 'reviewed_at' },
        ],
        checks: [
          check(
            'CHK_break_glass_reviews_outcome',
            `"outcome" IN ('justified', 'unjustified')`,
          ),
        ],
        foreignKeys: [fk('assignment_id', 'doctor_patient')],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('break_glass_reviews');
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_time_limited',
    );
    await queryRunner.dropCheckConstraint(
      'doctor_patient',
      'CHK_doctor_patient_kind',
    );
    await queryRunner.createCheckConstraints('doctor_patient', [
      check('CHK_doctor_patient_kind', `"kind" IN ('primary', 'shared')`),
      check(
        'CHK_doctor_patient_shared_ends',
        `"kind" <> 'shared' OR "ends_at" IS NOT NULL`,
      ),
    ]);
  }
}
