import type { MigrationInterface, QueryRunner } from 'typeorm';
import { accessNursePatientTable } from '@hospital/access';
import { check } from '@hospital/db';

const BEFORE = `'bp', 'pulse', 'resp_rate', 'temperature', 'spo2', 'weight', 'height', 'pain', 'glucose'`;

/**
 * Newborns:
 *   - Apgar score at 1, 5 and 10 minutes as vital signs (0-10): the baby's first status,
 *     encrypted, charted and never edited like every other reading
 *   - access_nurse_patient: local copy of the nurses' own (delivery team) access
 * On the partitioned observations table the CHECK applies to every partition.
 */
export class NewbornCare1795479200200 implements MigrationInterface {
  name = 'NewbornCare1795479200200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropCheckConstraint(
      'observations',
      'CHK_observations_type',
    );
    await queryRunner.createCheckConstraint(
      'observations',
      check(
        'CHK_observations_type',
        `"type" IN (${BEFORE}, 'apgar_1', 'apgar_5', 'apgar_10')`,
      ),
    );
    await queryRunner.createTable(accessNursePatientTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_nurse_patient');
    // only possible while no Apgar readings exist
    await queryRunner.dropCheckConstraint(
      'observations',
      'CHK_observations_type',
    );
    await queryRunner.createCheckConstraint(
      'observations',
      check('CHK_observations_type', `"type" IN (${BEFORE})`),
    );
  }
}
