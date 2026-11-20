import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { index, nullable, text, uuid } from '@hospital/db';

/** Copy of current admissions (from admissions' events) for the visitor lookup. */
export class CreateAdmittedCopy1795478500400 implements MigrationInterface {
  name = 'CreateAdmittedCopy1795478500400';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'admitted_copy',
        columns: [
          { ...uuid('admission_id'), isPrimary: true },
          uuid('patient_id'),
          text('status'),
          text('ward_code', nullable),
          text('ward_name', nullable),
          text('room_code', nullable),
          { name: 'version', type: 'int' },
        ],
        indices: [
          index('IDX_admitted_copy_patient_open', ['patient_id'], {
            where: `"status" IN ('active', 'discharging')`,
          }),
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('admitted_copy');
  }
}
