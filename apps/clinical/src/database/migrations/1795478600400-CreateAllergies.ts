import { Table } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  bytes,
  check,
  createdAt,
  index,
  nullable,
  text,
  textDefault,
  updatedAt,
  uuid,
  version,
} from '@hospital/db';

export class CreateAllergies1795478600400 implements MigrationInterface {
  name = 'CreateAllergies1795478600400';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'allergies',
        columns: [
          { ...uuid('id'), isPrimary: true },
          uuid('patient_id'),
          bytes('substance_enc'),
          text('atc_code', nullable),
          bytes('reaction_enc', nullable),
          text('severity'),
          text('status', textDefault('active')),
          uuid('recorded_by'),
          { ...createdAt(), name: 'recorded_at' },
          updatedAt(),
          version(),
        ],
        checks: [
          check(
            'CHK_allergies_severity',
            `"severity" IN ('mild', 'moderate', 'severe')`,
          ),
          check(
            'CHK_allergies_status',
            `"status" IN ('active', 'inactive', 'entered_in_error')`,
          ),
          // ATC level 1 to 5: J, J01, J01C, J01CA, J01CA04
          check(
            'CHK_allergies_atc_code',
            `"atc_code" IS NULL OR "atc_code" ~ '^[A-Z][0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?$'`,
          ),
        ],
        indices: [index('IDX_allergies_patient_id', ['patient_id'])],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('allergies');
  }
}
