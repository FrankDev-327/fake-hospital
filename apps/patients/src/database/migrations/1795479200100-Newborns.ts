import { Table, TableColumn } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { accessNursePatientTable } from '@hospital/access';
import {
  bytes,
  check,
  createdAt,
  fk,
  id,
  index,
  text,
  uuid,
} from '@hospital/db';

/**
 * Newborns:
 *   - first_name may be empty, but ONLY for a newborn (born_at_enc set): parents may not have
 *     chosen a name yet. Everyone else still needs one (CHECK).
 *   - born_at_enc: exact time of birth (hours of life matter), encrypted like the date of birth
 *   - patient_relations: the baby -> mother link, one mother per patient
 *   - access_nurse_patient: local copy of the nurses' own (delivery team) access
 */
export class Newborns1795479200100 implements MigrationInterface {
  name = 'Newborns1795479200100';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.changeColumn(
      'patients',
      'first_name',
      new TableColumn({ name: 'first_name', type: 'text', isNullable: true }),
    );
    await queryRunner.addColumn(
      'patients',
      new TableColumn(bytes('born_at_enc', { isNullable: true })),
    );
    await queryRunner.createCheckConstraint(
      'patients',
      check(
        'CHK_patients_first_name',
        `"first_name" IS NOT NULL OR "born_at_enc" IS NOT NULL`,
      ),
    );

    await queryRunner.createTable(
      new Table({
        name: 'patient_relations',
        columns: [
          id(),
          createdAt(),
          uuid('patient_id'),
          uuid('related_patient_id'),
          text('kind'),
          uuid('created_by'),
        ],
        checks: [
          check('CHK_patient_relations_kind', `"kind" IN ('mother')`),
          check(
            'CHK_patient_relations_not_self',
            `"patient_id" <> "related_patient_id"`,
          ),
        ],
        indices: [
          // one mother per patient
          index('UQ_patient_relations_patient_kind', ['patient_id', 'kind'], {
            isUnique: true,
          }),
          // "this mother's babies"
          index('IDX_patient_relations_related_patient_id', [
            'related_patient_id',
          ]),
        ],
        foreignKeys: [
          fk('patient_id', 'patients'),
          fk('related_patient_id', 'patients'),
        ],
      }),
    );

    await queryRunner.createTable(accessNursePatientTable());
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('access_nurse_patient');
    await queryRunner.dropTable('patient_relations');
    await queryRunner.dropCheckConstraint(
      'patients',
      'CHK_patients_first_name',
    );
    await queryRunner.dropColumn('patients', 'born_at_enc');
    // only possible once every newborn has a first name
    await queryRunner.changeColumn(
      'patients',
      'first_name',
      new TableColumn({ name: 'first_name', type: 'text' }),
    );
  }
}
